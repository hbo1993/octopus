"""Define workspace groups and register existing entity memberships."""

from alembic import op

revision = "0022_group_catalog"
down_revision = "0021_node_groups"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE node_group (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
            orientation text NOT NULL DEFAULT 'vertical'
                CHECK (orientation IN ('vertical', 'horizontal')),
            PRIMARY KEY (workspace_id, id)
        )
    """)
    op.execute("CREATE UNIQUE INDEX node_group_name ON node_group (workspace_id, lower(name))")
    # The owner backfills existing labels while the migration holds the node table lock.
    op.execute("ALTER TABLE node NO FORCE ROW LEVEL SECURITY")
    op.execute("""
        INSERT INTO node_group (workspace_id, name)
        SELECT DISTINCT ON (workspace_id, lower(label)) workspace_id, label
        FROM node CROSS JOIN LATERAL unnest(groups) AS member(label)
        ORDER BY workspace_id, lower(label), label
    """)
    op.execute("ALTER TABLE node FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE node_group ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE node_group FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY node_group_read ON node_group FOR SELECT TO octopus_app USING ({MEMBER})"
    )
    op.execute(
        "CREATE POLICY node_group_insert ON node_group FOR INSERT TO octopus_app WITH CHECK "
        f"({MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
        f"AND m.user_id = {UID} AND m.role = 'admin'))"
    )
    op.execute(
        "CREATE POLICY node_group_owner ON node_group FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT ON node_group TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE node_group")
