"""Configurable node appearance per node type (product owner, 2026-12-21).

``node_type.appearance`` holds the visual settings beyond colour and icon: shape, size, border
style, fill style and whether the label and the secondary label show. ``NULL`` (every existing
type) means the defaults, which draw exactly as before: a medium circle, solid fill, no border,
both labels shown. View configuration only: it never changes graph facts.

Revision ID: 0050_node_type_appearance
Revises: 0049_event_no_color
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0050_node_type_appearance"
down_revision = "0049_event_no_color"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("node_type", sa.Column("appearance", JSONB, nullable=True))
    op.create_check_constraint(
        "node_type_appearance_object",
        "node_type",
        "appearance IS NULL OR jsonb_typeof(appearance) = 'object'",
    )


def downgrade() -> None:
    op.drop_constraint("node_type_appearance_object", "node_type", type_="check")
    op.drop_column("node_type", "appearance")
