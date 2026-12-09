"""CP3: relationship_type and relationship with RLS.

Same conventions as 0003: ``workspace_id`` first, PK ``(workspace_id, id)``, composite FKs, FORCE
RLS, split ``*_app`` (membership) / ``*_owner`` (context-only) policies, and no DELETE for
``octopus_app`` (relationships are superseded or archived, never deleted).

``relationship`` is deliberately minimal in CP3: no properties, validity dates, context node,
strength or cardinality (deferred to M1.4/M1.7). The enum types come from 0003. Endpoints and
type of a relationship are immutable (BEFORE UPDATE trigger); changes are modelled by supersede.

Revision ID: 0006_cp3_relationships
Revises: 0005_property_value_node_type
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0006_cp3_relationships"
down_revision: str | None = "0005_property_value_node_type"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"

TABLES = ("relationship_type", "relationship")

_SHARED = """
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          created_at    timestamptz NOT NULL DEFAULT now(),
          created_by    uuid NOT NULL REFERENCES user_account(id),
          updated_at    timestamptz NOT NULL DEFAULT now(),
          updated_by    uuid NOT NULL REFERENCES user_account(id),
"""

_CLAIM = """
          claim_type    claim_type NOT NULL DEFAULT 'fact',
          origin        claim_origin NOT NULL DEFAULT 'manual',
          verification  claim_verification NOT NULL DEFAULT 'unverified',
          lifecycle     claim_lifecycle NOT NULL DEFAULT 'active',
          distribution  distribution NOT NULL DEFAULT 'standard',
          asserted_by   uuid NOT NULL REFERENCES user_account(id),
          recorded_at   timestamptz NOT NULL DEFAULT now(),
          superseded_by_id uuid,
          version       integer NOT NULL DEFAULT 1,
          conformance   text NOT NULL DEFAULT 'ok' CHECK (conformance IN ('ok', 'non_conforming')),
          conformance_issues jsonb NOT NULL DEFAULT '[]',
          CHECK (claim_type <> 'assessment'),
          CHECK (lifecycle <> 'pending'),
          CHECK ((lifecycle = 'superseded') = (superseded_by_id IS NOT NULL)),
"""


def _create_policy(
    table: str, name: str, cmd: str, role: str, using: str | None, check: str | None
):
    sql = f"CREATE POLICY {name} ON {table} FOR {cmd} TO {role}"
    if using:
        sql += f" USING ({using})"
    if check:
        sql += f" WITH CHECK ({check})"
    op.execute(sql)


def upgrade() -> None:
    op.execute(
        f"""
        CREATE TABLE relationship_type ({_SHARED}
          key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{{0,62}}$'),
          label         text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
          description   text CHECK (char_length(description) <= 2000),
          color         text,
          forward_label text NOT NULL CHECK (char_length(forward_label) BETWEEN 1 AND 120),
          inverse_label text NOT NULL CHECK (char_length(inverse_label) BETWEEN 1 AND 120),
          is_symmetric  boolean NOT NULL DEFAULT false,
          source_types  uuid[],
          target_types  uuid[],
          allow_self_loop boolean NOT NULL DEFAULT false,
          version       integer NOT NULL DEFAULT 1,
          archived_at   timestamptz,
          distribution_default distribution NOT NULL DEFAULT 'standard',
          PRIMARY KEY (workspace_id, id),
          UNIQUE (workspace_id, key),
          CHECK (NOT is_symmetric OR forward_label = inverse_label),
          CHECK (NOT is_symmetric OR source_types IS NOT DISTINCT FROM target_types)
        )
        """
    )
    op.execute(
        f"""
        CREATE TABLE relationship ({_SHARED}
          relationship_type_id uuid NOT NULL,
          source_id     uuid NOT NULL,
          target_id     uuid NOT NULL,
          archived_at   timestamptz,
          {_CLAIM}
          PRIMARY KEY (workspace_id, id),
          CHECK ((lifecycle = 'archived') = (archived_at IS NOT NULL)),
          FOREIGN KEY (workspace_id, relationship_type_id)
            REFERENCES relationship_type (workspace_id, id),
          FOREIGN KEY (workspace_id, source_id) REFERENCES node (workspace_id, id),
          FOREIGN KEY (workspace_id, target_id) REFERENCES node (workspace_id, id),
          FOREIGN KEY (workspace_id, superseded_by_id) REFERENCES relationship (workspace_id, id)
        )
        """
    )
    op.execute(
        "CREATE INDEX relationship_source_idx ON relationship (workspace_id, source_id) "
        "WHERE lifecycle = 'active'"
    )
    op.execute(
        "CREATE INDEX relationship_target_idx ON relationship (workspace_id, target_id) "
        "WHERE lifecycle = 'active'"
    )
    op.execute(
        "CREATE INDEX relationship_type_idx ON relationship (workspace_id, relationship_type_id)"
    )

    op.execute(
        """
        CREATE FUNCTION octopus_relationship_endpoints_immutable() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          IF NEW.source_id IS DISTINCT FROM OLD.source_id
             OR NEW.target_id IS DISTINCT FROM OLD.target_id
             OR NEW.relationship_type_id IS DISTINCT FROM OLD.relationship_type_id THEN
            RAISE EXCEPTION 'relationship type and endpoints are immutable'
              USING ERRCODE = 'integrity_constraint_violation';
          END IF;
          RETURN NEW;
        END
        $$
        """
    )
    op.execute("ALTER FUNCTION octopus_relationship_endpoints_immutable() OWNER TO octopus_owner")
    op.execute("REVOKE ALL ON FUNCTION octopus_relationship_endpoints_immutable() FROM PUBLIC")
    op.execute(
        "GRANT EXECUTE ON FUNCTION octopus_relationship_endpoints_immutable() TO octopus_app"
    )
    op.execute(
        "CREATE TRIGGER relationship_endpoints_immutable BEFORE UPDATE ON relationship "
        "FOR EACH ROW EXECUTE FUNCTION octopus_relationship_endpoints_immutable()"
    )

    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        member = f"workspace_id = {WS} AND {MEMBER}"
        ctx = f"workspace_id = {WS}"
        for cmd, using, check in (
            ("SELECT", member, None),
            ("INSERT", None, member),
            ("UPDATE", member, member),
        ):
            _create_policy(table, f"{table}_{cmd.lower()}_app", cmd, "octopus_app", using, check)
        _create_policy(table, f"{table}_all_owner", "ALL", "octopus_owner", ctx, ctx)
        op.execute(f"GRANT SELECT, INSERT, UPDATE ON {table} TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE relationship")
    op.execute("DROP FUNCTION octopus_relationship_endpoints_immutable()")
    op.execute("DROP TABLE relationship_type")
