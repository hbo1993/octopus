"""Import instructions: the user's guidance on how Claude should model the client.

Each import keeps the instructions it ran with, so its results can be understood later.

Revision ID: 0040_import_instructions
Revises: 0039_one_data_mode
"""

from alembic import op

revision = "0040_import_instructions"
down_revision = "0039_one_data_mode"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE bootstrap_run ADD COLUMN instructions text NOT NULL DEFAULT '' "
        "CHECK (char_length(instructions) <= 8000)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE bootstrap_run DROP COLUMN instructions")
