"""Allow one graph subtitle property per node type."""

from alembic import op

revision = "0024_secondary_display_property"
down_revision = "0023_edit_groups"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN secondary_display_property_id uuid")
    op.execute("""
        ALTER TABLE node_type
        ADD CONSTRAINT node_type_secondary_display_property_fkey
        FOREIGN KEY (workspace_id, secondary_display_property_id, id)
        REFERENCES property_def (workspace_id, id, node_type_id)
        ON DELETE SET NULL (secondary_display_property_id)
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE node_type DROP COLUMN secondary_display_property_id")
