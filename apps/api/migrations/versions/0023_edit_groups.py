"""Allow workspace administrators to update versioned group definitions."""

from alembic import op

revision = "0023_edit_groups"
down_revision = "0022_group_catalog"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
ADMIN = (
    f"workspace_id = {WS} AND EXISTS (SELECT 1 FROM membership m "
    f"WHERE m.workspace_id = {WS} AND m.user_id = {UID} AND m.role = 'admin')"
)


def upgrade() -> None:
    op.execute("ALTER TABLE node_group ADD COLUMN version integer NOT NULL DEFAULT 1")
    op.execute(
        "CREATE POLICY node_group_update ON node_group FOR UPDATE TO octopus_app "
        f"USING ({ADMIN}) WITH CHECK ({ADMIN})"
    )
    op.execute("GRANT UPDATE (name, orientation, version) ON node_group TO octopus_app")


def downgrade() -> None:
    op.execute("REVOKE UPDATE (name, orientation, version) ON node_group FROM octopus_app")
    op.execute("DROP POLICY node_group_update ON node_group")
    op.execute("ALTER TABLE node_group DROP COLUMN version")
