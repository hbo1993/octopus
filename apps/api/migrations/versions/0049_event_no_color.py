"""Event types default to "no colour" (product owner, 2026-12-21).

A node type colour may be ``none``: the node takes the graph's background with an outline, so its
icon alone says what it is. Event types that never had a colour (``color IS NULL``) get ``none``;
an Event type someone gave a colour keeps it. New workspaces create their Event type with ``none``.

Data only, no schema change. Downgrade puts ``NULL`` back where ``none`` was set on event types.

Revision ID: 0049_event_no_color
Revises: 0048_event_channels
"""

from alembic import op

revision = "0049_event_no_color"
down_revision = "0048_event_channels"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE node_type SET color = 'none' WHERE is_event AND color IS NULL")


def downgrade() -> None:
    op.execute("UPDATE node_type SET color = NULL WHERE is_event AND color = 'none'")
