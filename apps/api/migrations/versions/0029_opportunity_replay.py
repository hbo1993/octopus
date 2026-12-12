"""Include historical opportunity details and MEDPICC assignments in graph replay."""

from alembic import op

revision = "0029_opportunity_replay"
down_revision = "0028_graph_replay"
branch_labels = None
depends_on = None

_WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
_UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
_MEMBER = f"workspace_id = {_WS} AND octopus_is_member({_WS}, {_UID})"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE opportunity_revision (
            revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            workspace_id uuid NOT NULL,
            opportunity_id uuid NOT NULL,
            subject_id uuid NOT NULL,
            at timestamptz NOT NULL DEFAULT transaction_timestamp(),
            value jsonb NOT NULL,
            FOREIGN KEY (workspace_id, opportunity_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
            FOREIGN KEY (workspace_id, subject_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX opportunity_revision_lookup_idx
          ON opportunity_revision(workspace_id, opportunity_id, subject_id, at DESC, revision DESC)
    """)
    op.execute(
        "CREATE INDEX opportunity_revision_subject_idx ON opportunity_revision(workspace_id, subject_id)"
    )
    op.execute("ALTER TABLE node NO FORCE ROW LEVEL SECURITY")
    for table, field, subject in (
        ("opportunity_details", "notes", "opportunity_id"),
        ("opportunity_tag", "tags", "node_id"),
    ):
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"""
            INSERT INTO opportunity_revision (workspace_id, opportunity_id, subject_id, at, value)
            SELECT r.workspace_id, r.opportunity_id, r.{subject}, greatest(n.created_at, subject.created_at),
                   to_jsonb(r.{field})
            FROM {table} r JOIN node n ON (n.workspace_id, n.id) = (r.workspace_id, r.opportunity_id)
            JOIN node subject ON (subject.workspace_id, subject.id) = (r.workspace_id, r.{subject})
        """)
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(f"""
            CREATE FUNCTION octopus_capture_{table}_revision() RETURNS trigger LANGUAGE plpgsql
            SET search_path = pg_catalog, public AS $$
            BEGIN
                IF TG_OP = 'UPDATE' AND NEW.{field} = OLD.{field} THEN
                    RETURN NEW;
                END IF;
                INSERT INTO opportunity_revision (workspace_id, opportunity_id, subject_id, value)
                VALUES (NEW.workspace_id, NEW.opportunity_id, NEW.{subject}, to_jsonb(NEW.{field}));
                RETURN NEW;
            END
            $$
        """)
        op.execute(f"""
            CREATE TRIGGER graph_replay_capture AFTER INSERT OR UPDATE ON {table}
            FOR EACH ROW EXECUTE FUNCTION octopus_capture_{table}_revision()
        """)
    op.execute("ALTER TABLE node FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE opportunity_revision ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE opportunity_revision FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY opportunity_revision_read ON opportunity_revision FOR SELECT TO octopus_app USING ({_MEMBER})"
    )
    op.execute(f"""
        CREATE POLICY opportunity_revision_insert ON opportunity_revision FOR INSERT TO octopus_app WITH CHECK (
            {_MEMBER} AND EXISTS (
                SELECT 1 FROM membership m
                WHERE m.workspace_id = {_WS} AND m.user_id = {_UID} AND m.role IN ('admin', 'editor')
            )
        )
    """)
    op.execute(
        f"CREATE POLICY opportunity_revision_owner_insert ON opportunity_revision "
        f"FOR INSERT TO octopus_owner WITH CHECK (workspace_id = {_WS})"
    )
    op.execute("GRANT SELECT, INSERT ON opportunity_revision TO octopus_app")


def downgrade() -> None:
    for table in ("opportunity_details", "opportunity_tag"):
        op.execute(f"DROP TRIGGER graph_replay_capture ON {table}")
        op.execute(f"DROP FUNCTION octopus_capture_{table}_revision()")
    op.execute("DROP TABLE opportunity_revision")
