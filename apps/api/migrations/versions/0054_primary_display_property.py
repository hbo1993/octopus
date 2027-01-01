"""Display 1 field per node type.

``node_type.primary_display_property_id``: a short-text field whose value is kept equal to the
record's name (``node.display_name``). Cleared when the field is deleted, like the Display 2
field (``secondary_display_property_id``).

Revision ID: 0054_primary_display_property
Revises: 0053_relationship_notes
"""

from alembic import op

revision = "0054_primary_display_property"
down_revision = "0053_relationship_notes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN primary_display_property_id uuid")
    op.execute("""
        ALTER TABLE node_type
        ADD CONSTRAINT node_type_primary_display_property_fkey
        FOREIGN KEY (workspace_id, primary_display_property_id, id)
        REFERENCES property_def (workspace_id, id, node_type_id)
        ON DELETE SET NULL (primary_display_property_id)
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE node_type DROP COLUMN primary_display_property_id")
