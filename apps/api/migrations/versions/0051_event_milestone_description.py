"""Events and milestones get a Description; events always take notes and act as context
(product owner, 2026-12-25).

An event's or milestone's name is its subject (the label on the graph); the details go in a
long-text "Description" property that every Event and Milestone type now has. Event types are
always notes-capable and context-capable: the type screen shows both ticked and locked.

Data only, no schema change. Each Event and Milestone type without a ``description`` property gets
one (long text, first in display order), created and updated by the type's own creator. Downgrade
leaves the properties (their values may hold data) and the flags as they are.

Revision ID: 0051_event_milestone_description
Revises: 0050_node_type_appearance
"""

from alembic import op

revision = "0051_event_milestone_description"
down_revision = "0050_node_type_appearance"
branch_labels = None
depends_on = None


BACKFILL_TABLES = ("node_type", "property_def", "workspace")


def upgrade() -> None:
    # The backfill spans every workspace: row security is lifted for it, as in 0048.
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute(
        """
        INSERT INTO property_def (workspace_id, node_type_id, key, label, datatype, display_order,
                                  created_by, updated_by)
        SELECT nt.workspace_id, nt.id, 'description', 'Description', 'long_text',
               coalesce((SELECT min(p.display_order) FROM property_def p
                         WHERE p.workspace_id = nt.workspace_id AND p.node_type_id = nt.id), 1) - 1,
               nt.created_by, nt.created_by
        FROM node_type nt
        WHERE (nt.is_event OR nt.is_milestone)
          AND NOT EXISTS (SELECT 1 FROM property_def p
                          WHERE p.workspace_id = nt.workspace_id AND p.node_type_id = nt.id
                            AND p.key = 'description')
        """
    )
    op.execute(
        "UPDATE node_type SET has_notes = true, is_context_capable = true "
        "WHERE is_event AND NOT (has_notes AND is_context_capable)"
    )
    op.execute(
        "UPDATE workspace SET ontology_revision = ontology_revision + 1 "
        "WHERE id IN (SELECT workspace_id FROM node_type WHERE is_event OR is_milestone)"
    )
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    pass
