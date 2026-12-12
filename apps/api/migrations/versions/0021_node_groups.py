"""Store ordered group labels on entities."""

from alembic import op

revision = "0021_node_groups"
down_revision = "0020_change_sets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node ADD COLUMN groups text[] NOT NULL DEFAULT '{}'::text[]")


def downgrade() -> None:
    op.execute("ALTER TABLE node DROP COLUMN groups")
