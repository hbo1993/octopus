"""Record graph revisions for read-only timeline playback."""

from alembic import op

revision = "0028_graph_replay"
down_revision = "0027_tasks"
branch_labels = None
depends_on = None

_WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
_UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
_MEMBER = f"workspace_id = {_WS} AND octopus_is_member({_WS}, {_UID})"

_NODE = """jsonb_build_object(
    'display_name', n.display_name, 'groups', n.groups, 'is_draft', n.is_draft,
    'lifecycle', n.lifecycle, 'archived_at', n.archived_at, 'starts_on', n.starts_on
)"""
_EDGE = """jsonb_build_object(
    'lifecycle', n.lifecycle, 'archived_at', n.archived_at, 'context_node_id', n.context_node_id,
    'valid_from', n.valid_from, 'valid_from_status', n.valid_from_status,
    'valid_to', n.valid_to, 'valid_to_status', n.valid_to_status
)"""


def upgrade() -> None:
    op.execute("ALTER TABLE node ADD COLUMN starts_on date")
    op.execute("""
        CREATE TABLE graph_revision (
            revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            node_id uuid,
            relationship_id uuid,
            at timestamptz NOT NULL,
            baseline boolean NOT NULL DEFAULT false,
            state jsonb NOT NULL,
            CHECK (num_nonnulls(node_id, relationship_id) = 1),
            FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
            FOREIGN KEY (workspace_id, relationship_id) REFERENCES relationship(workspace_id, id)
                ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX graph_revision_node_idx ON graph_revision(workspace_id, node_id, at DESC, revision DESC)
        WHERE node_id IS NOT NULL
    """)
    op.execute("""
        CREATE INDEX graph_revision_edge_idx ON graph_revision(workspace_id, relationship_id, at DESC, revision DESC)
        WHERE relationship_id IS NOT NULL
    """)
    op.execute("CREATE INDEX graph_revision_timeline_idx ON graph_revision(workspace_id, at DESC)")
    # The owner must see all existing rows during the migration. This temporary DDL and the
    # backfill commit together, while the source tables are locked against concurrent writers.
    for table, column, projection in (
        ("node", "node_id", _NODE),
        ("relationship", "relationship_id", _EDGE),
    ):
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"""
            INSERT INTO graph_revision (workspace_id, {column}, at, state, baseline)
            SELECT n.workspace_id, n.id, n.created_at, {projection}, true FROM {table} n
        """)
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        name = f"octopus_capture_{table}_revision"
        op.execute(f"""
            CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql
            SET search_path = pg_catalog, public AS $$
            DECLARE
                n {table}%ROWTYPE := NEW;
                snapshot_state jsonb := {projection};
            BEGIN
                IF TG_OP = 'UPDATE' THEN
                    n := OLD;
                    IF snapshot_state = {projection} THEN
                        RETURN NEW;
                    END IF;
                END IF;
                INSERT INTO graph_revision (workspace_id, {column}, at, state)
                VALUES (
                    NEW.workspace_id, NEW.id,
                    CASE WHEN TG_OP = 'INSERT' THEN NEW.created_at ELSE transaction_timestamp() END,
                    snapshot_state
                );
                RETURN NEW;
            END
            $$
        """)
        op.execute(f"""
            CREATE TRIGGER graph_replay_capture AFTER INSERT OR UPDATE ON {table}
            FOR EACH ROW EXECUTE FUNCTION {name}()
        """)
    op.execute("ALTER TABLE graph_revision ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE graph_revision FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY graph_revision_read ON graph_revision FOR SELECT TO octopus_app USING ({_MEMBER})"
    )
    op.execute(f"""
        CREATE POLICY graph_revision_insert ON graph_revision FOR INSERT TO octopus_app WITH CHECK (
            {_MEMBER} AND EXISTS (
                SELECT 1 FROM membership m
                WHERE m.workspace_id = {_WS} AND m.user_id = {_UID} AND m.role IN ('admin', 'editor')
            )
        )
    """)
    op.execute(
        f"CREATE POLICY graph_revision_owner_insert ON graph_revision "
        f"FOR INSERT TO octopus_owner WITH CHECK (workspace_id = {_WS})"
    )
    op.execute("GRANT SELECT, INSERT ON graph_revision TO octopus_app")


def downgrade() -> None:
    for table in ("node", "relationship"):
        op.execute(f"DROP TRIGGER graph_replay_capture ON {table}")
        op.execute(f"DROP FUNCTION octopus_capture_{table}_revision()")
    op.execute("DROP TABLE graph_revision")
    op.execute("ALTER TABLE node DROP COLUMN starts_on")
