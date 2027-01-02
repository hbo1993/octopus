"""Work event channel: dated pieces of work the team delivered (ADR-0026).

Adds a "Work" channel (wrench icon) at the end of every workspace's channel list, unless the
workspace already has a channel with that name. New workspaces get it from
``octopus.modules.graph.channels.DEFAULT_CHANNELS``.

Revision ID: 0055_work_channel
Revises: 0054_primary_display_property
"""

from alembic import op

revision = "0055_work_channel"
down_revision = "0054_primary_display_property"
branch_labels = None
depends_on = None

TABLES = ("workspace", "event_channel")


def upgrade() -> None:
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute("""
        INSERT INTO event_channel (workspace_id, name, icon_key, position)
        SELECT w.id, 'Work', 'wrench',
               COALESCE((SELECT max(c.position) + 1 FROM event_channel c
                         WHERE c.workspace_id = w.id), 0)
        FROM workspace w
        WHERE NOT EXISTS (SELECT 1 FROM event_channel c
                          WHERE c.workspace_id = w.id AND lower(c.name) = 'work')
    """)
    op.execute("UPDATE workspace SET ontology_revision = ontology_revision + 1")
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # Keep the channel: events may already use it, and administrators can archive it.
    pass
