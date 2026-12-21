"""Important events and notes, marked on the replay timeline (product owner, 2026-12-21).

* ``node.is_important``: used for event nodes only (the commands refuse it on other types and the
  reads report it as false for them).
* ``node_note.important``: any note may be flagged.

Both default to false, so existing rows are unchanged. ``octopus_app`` already holds table-level
UPDATE on both tables, and RLS policies apply per row, so no grant or policy changes. Partial
indexes serve the workspace-scoped timeline read of important items.

Purely additive. Downgrade drops the columns.

Revision ID: 0047_important_flags
Revises: 0046_property_def_delete
"""

from alembic import op

revision = "0047_important_flags"
down_revision = "0046_property_def_delete"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node ADD COLUMN is_important boolean NOT NULL DEFAULT false")
    op.execute("ALTER TABLE node_note ADD COLUMN important boolean NOT NULL DEFAULT false")
    op.execute(
        "CREATE INDEX node_important_idx ON node (workspace_id, starts_on) WHERE is_important"
    )
    op.execute(
        "CREATE INDEX node_note_important_idx ON node_note (workspace_id, created_at) "
        "WHERE important"
    )


def downgrade() -> None:
    op.execute("DROP INDEX node_note_important_idx")
    op.execute("DROP INDEX node_important_idx")
    op.execute("ALTER TABLE node_note DROP COLUMN important")
    op.execute("ALTER TABLE node DROP COLUMN is_important")
