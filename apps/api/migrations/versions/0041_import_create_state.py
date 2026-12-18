"""One-step import: what Create graph still has to do, so it can be resumed after a failure.

Holds who the importer said they are and the tasks for what the file leaves missing, until
Create graph has finished. NULL for imports made with the older stepwise flow.

Revision ID: 0041_import_create_state
Revises: 0040_import_instructions
"""

from alembic import op

revision = "0041_import_create_state"
down_revision = "0040_import_instructions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE bootstrap_run ADD COLUMN create_state jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE bootstrap_run DROP COLUMN create_state")
