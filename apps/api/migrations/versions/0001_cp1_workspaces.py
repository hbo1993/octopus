"""CP1: identity, sessions, workspaces, membership, governance and append-only audit.

Runs as octopus_owner (env.py does SET ROLE). RLS is ENABLEd and FORCEd on every tenant table
and fails closed when app.workspace_id / app.user_id are unset.

Revision ID: 0001_cp1_workspaces
Revises:
Create Date: 2026-12-08
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0001_cp1_workspaces"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"


def _force_rls(table: str) -> None:
    op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def upgrade() -> None:
    # ---- Identity (cross-workspace, no RLS) -------------------------------------------------
    op.execute(
        """
        CREATE TABLE user_account (
          id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          issuer        text NOT NULL,
          subject       text NOT NULL,
          email         text NOT NULL,
          display_name  text NOT NULL,
          created_at    timestamptz NOT NULL DEFAULT now(),
          last_seen_at  timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT user_account_issuer_subject_key UNIQUE (issuer, subject)
        )
        """
    )
    op.execute("CREATE INDEX user_account_email_idx ON user_account (lower(email))")

    # Cookie carries an opaque random token; only its SHA-256 is stored here.
    op.execute(
        """
        CREATE TABLE session (
          id              text PRIMARY KEY,
          user_id         uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
          csrf_token      text NOT NULL,
          created_at      timestamptz NOT NULL DEFAULT now(),
          last_active_at  timestamptz NOT NULL DEFAULT now(),
          expires_at      timestamptz NOT NULL
        )
        """
    )
    op.execute("CREATE INDEX session_user_idx ON session (user_id)")

    # ---- Workspaces -------------------------------------------------------------------------
    op.execute(
        """
        CREATE TABLE workspace (
          id          uuid PRIMARY KEY,
          name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
          data_flag   text NOT NULL CHECK (data_flag IN ('synthetic', 'real')),
          created_by  uuid NOT NULL REFERENCES user_account(id),
          created_at  timestamptz NOT NULL DEFAULT now(),
          version     integer NOT NULL DEFAULT 1
        )
        """
    )
    op.execute(
        """
        CREATE TABLE membership (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          user_id       uuid NOT NULL REFERENCES user_account(id),
          role          text NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
          added_by      uuid NOT NULL REFERENCES user_account(id),
          added_at      timestamptz NOT NULL DEFAULT now(),
          version       integer NOT NULL DEFAULT 1,
          PRIMARY KEY (workspace_id, user_id)
        )
        """
    )
    op.execute("CREATE INDEX membership_user_idx ON membership (user_id)")

    # Governance record: holds the add-member reason (never copied into audit_event).
    op.execute(
        """
        CREATE TABLE membership_change (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          user_id       uuid NOT NULL REFERENCES user_account(id),
          kind          text NOT NULL CHECK (kind IN ('add', 'change_role', 'remove')),
          reason        text CHECK (reason IS NULL OR char_length(reason) BETWEEN 1 AND 500),
          actor_id      uuid NOT NULL REFERENCES user_account(id),
          at            timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE notification (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          recipient_id  uuid NOT NULL REFERENCES user_account(id),
          kind          text NOT NULL CHECK (kind ~ '^[a-z_]+\\.[a-z_]+$'),
          subject_id    uuid,
          created_at    timestamptz NOT NULL DEFAULT now(),
          read_at       timestamptz,
          PRIMARY KEY (workspace_id, id)
        )
        """
    )
    op.execute("CREATE INDEX notification_recipient_idx ON notification (recipient_id, created_at)")

    # ---- Audit (append-only, partitioned per workspace) -------------------------------------
    op.execute(
        """
        CREATE TABLE audit_event (
          workspace_id  uuid NOT NULL,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
          actor_id      uuid NOT NULL,
          actor_kind    text NOT NULL CHECK (actor_kind IN ('user', 'ai_for_user')),
          approver_id   uuid,
          source        text NOT NULL CHECK (source ~ '^[a-z_]+$'),
          command       text NOT NULL CHECK (command ~ '^[a-z_]+\\.[a-z_]+$'),
          target_ids    uuid[] NOT NULL DEFAULT '{}',
          field_keys    text[] NOT NULL DEFAULT '{}'
                        CHECK (array_to_string(field_keys, ',') ~ '^([a-z_]+(,[a-z_]+)*)?$'),
          request_id    text CHECK (request_id IS NULL OR request_id ~ '^[A-Za-z0-9-]{1,64}$'),
          PRIMARY KEY (workspace_id, id)
        ) PARTITION BY LIST (workspace_id)
        """
    )
    op.execute(
        "CREATE INDEX audit_event_ws_time_idx ON audit_event (workspace_id, occurred_at DESC, id DESC)"
    )

    op.execute(
        """
        CREATE FUNCTION octopus_raise_immutable() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          RAISE EXCEPTION 'audit_event is append-only' USING ERRCODE = '42501';
        END
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_event "
        "FOR EACH ROW EXECUTE FUNCTION octopus_raise_immutable()"
    )

    op.execute(
        """
        CREATE FUNCTION octopus_workspace_data_flag_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          IF OLD.data_flag = 'real' AND NEW.data_flag <> 'real' THEN
            RAISE EXCEPTION 'data_flag cannot change from real to synthetic'
              USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END
        $$
        """
    )
    op.execute(
        "CREATE TRIGGER workspace_data_flag_guard BEFORE UPDATE OF data_flag ON workspace "
        "FOR EACH ROW EXECUTE FUNCTION octopus_workspace_data_flag_guard()"
    )

    # Creates the audit partition for the workspace in the current transaction context only.
    op.execute(
        f"""
        CREATE FUNCTION octopus_create_audit_partition(ws uuid) RETURNS void
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          IF ws IS NULL OR ws IS DISTINCT FROM {WS} THEN
            RAISE EXCEPTION 'workspace context mismatch' USING ERRCODE = '42501';
          END IF;
          EXECUTE format(
            'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.audit_event FOR VALUES IN (%L)',
            'audit_event_w_' || replace(ws::text, '-', ''), ws
          );
        END
        $$
        """
    )
    for fn in (
        "octopus_raise_immutable()",
        "octopus_workspace_data_flag_guard()",
        "octopus_create_audit_partition(uuid)",
    ):
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION octopus_create_audit_partition(uuid) TO octopus_app")

    # ---- Row-level security ------------------------------------------------------------------
    for table in ("workspace", "membership", "membership_change", "notification", "audit_event"):
        _force_rls(table)

    op.execute(
        f"""
        CREATE POLICY ws_select ON workspace FOR SELECT
          USING (id = {WS} OR id IN (SELECT m.workspace_id FROM membership m WHERE m.user_id = {UID}))
        """
    )
    op.execute(f"CREATE POLICY ws_insert ON workspace FOR INSERT WITH CHECK (id = {WS})")
    op.execute(
        f"CREATE POLICY ws_update ON workspace FOR UPDATE USING (id = {WS}) WITH CHECK (id = {WS})"
    )

    op.execute(
        f"CREATE POLICY m_select ON membership FOR SELECT "
        f"USING (user_id = {UID} OR workspace_id = {WS})"
    )
    op.execute(f"CREATE POLICY m_insert ON membership FOR INSERT WITH CHECK (workspace_id = {WS})")
    op.execute(
        f"CREATE POLICY m_update ON membership FOR UPDATE "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute(f"CREATE POLICY m_delete ON membership FOR DELETE USING (workspace_id = {WS})")

    op.execute(
        f"CREATE POLICY mc_select ON membership_change FOR SELECT USING (workspace_id = {WS})"
    )
    op.execute(
        f"CREATE POLICY mc_insert ON membership_change FOR INSERT WITH CHECK (workspace_id = {WS})"
    )

    op.execute(
        f"CREATE POLICY n_select ON notification FOR SELECT "
        f"USING (workspace_id = {WS} AND recipient_id = {UID})"
    )
    op.execute(
        f"CREATE POLICY n_insert ON notification FOR INSERT WITH CHECK (workspace_id = {WS})"
    )
    op.execute(
        f"CREATE POLICY n_update ON notification FOR UPDATE "
        f"USING (workspace_id = {WS} AND recipient_id = {UID}) "
        f"WITH CHECK (workspace_id = {WS} AND recipient_id = {UID})"
    )

    op.execute(f"CREATE POLICY a_select ON audit_event FOR SELECT USING (workspace_id = {WS})")
    op.execute(f"CREATE POLICY a_insert ON audit_event FOR INSERT WITH CHECK (workspace_id = {WS})")

    # ---- Grants (least privilege for the application role) ----------------------------------
    op.execute("GRANT SELECT, INSERT, UPDATE ON user_account TO octopus_app")
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON session TO octopus_app")
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON workspace, membership TO octopus_app")
    op.execute("GRANT SELECT, INSERT ON membership_change TO octopus_app")
    op.execute("GRANT SELECT, INSERT, UPDATE ON notification TO octopus_app")
    op.execute("REVOKE ALL ON audit_event FROM octopus_app")
    op.execute("GRANT SELECT, INSERT ON audit_event TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS audit_event CASCADE")
    op.execute("DROP FUNCTION IF EXISTS octopus_create_audit_partition(uuid)")
    op.execute("DROP TABLE IF EXISTS notification, membership_change, membership CASCADE")
    op.execute("DROP TABLE IF EXISTS workspace CASCADE")
    op.execute("DROP FUNCTION IF EXISTS octopus_workspace_data_flag_guard()")
    op.execute("DROP FUNCTION IF EXISTS octopus_raise_immutable()")
    op.execute("DROP TABLE IF EXISTS session, user_account CASCADE")
