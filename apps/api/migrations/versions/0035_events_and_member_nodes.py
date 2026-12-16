"""Planned events, their confirmation tasks, and the node that represents each member.

- ``node_type.is_event`` (default false): records of the type are events with a business date
  (``node.starts_on``) and ``node.event_status`` ``planned`` or ``confirmed``. Turning the flag off
  hides the status without deleting it, like ``has_power_interest``.
- ``task.event_id``: the event a "Confirm: ..." task was created for (at most one task per event).
  Confirming the event closes it; moving the event moves its due date.
- ``member_node``: the graph node that represents a member in a workspace. Each member sets only
  their own row; every member can read them. One member per node, one node per member.
- Every workspace gets the default team group (``Unit8``), which new members' own nodes join.

Revision ID: 0035_events_and_member_nodes
Revises: 0034_power_interest
"""

from alembic import op

revision = "0035_events_and_member_nodes"
down_revision = "0034_power_interest"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
SELF = f"{MEMBER} AND user_id = {UID}"
TEAM_GROUP = "Unit8"


def upgrade() -> None:
    op.execute("ALTER TABLE node_type ADD COLUMN is_event boolean NOT NULL DEFAULT false")
    op.execute("""
        ALTER TABLE node ADD COLUMN event_status text
            CONSTRAINT node_event_status_check CHECK (event_status IN ('planned', 'confirmed'))
    """)
    op.execute("ALTER TABLE task ADD COLUMN event_id uuid")
    op.execute("""
        ALTER TABLE task ADD CONSTRAINT task_event_fk FOREIGN KEY (workspace_id, event_id)
            REFERENCES node(workspace_id, id) ON DELETE SET NULL (event_id)
    """)
    op.execute(
        "CREATE UNIQUE INDEX task_event_idx ON task(workspace_id, event_id) "
        "WHERE event_id IS NOT NULL"
    )

    op.execute("""
        CREATE TABLE member_node (
            workspace_id uuid NOT NULL,
            user_id uuid NOT NULL,
            node_id uuid NOT NULL,
            linked_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (workspace_id, user_id),
            FOREIGN KEY (workspace_id, user_id) REFERENCES membership(workspace_id, user_id)
                ON DELETE CASCADE,
            FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id)
                ON DELETE CASCADE
        )
    """)
    op.execute("CREATE UNIQUE INDEX member_node_node_idx ON member_node(workspace_id, node_id)")
    op.execute("ALTER TABLE member_node ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE member_node FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY member_node_read ON member_node FOR SELECT TO octopus_app USING ({MEMBER})"
    )
    op.execute(
        f"CREATE POLICY member_node_insert ON member_node FOR INSERT TO octopus_app "
        f"WITH CHECK ({SELF})"
    )
    op.execute(
        f"CREATE POLICY member_node_update ON member_node FOR UPDATE TO octopus_app "
        f"USING ({SELF}) WITH CHECK ({SELF})"
    )
    op.execute(
        f"CREATE POLICY member_node_delete ON member_node FOR DELETE TO octopus_app USING ({SELF})"
    )
    op.execute(
        "CREATE POLICY member_node_owner ON member_node FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON member_node TO octopus_app")

    # Default team group in every existing workspace (new ones get it at creation).
    op.execute("ALTER TABLE node_group NO FORCE ROW LEVEL SECURITY")
    op.execute(f"""
        INSERT INTO node_group (workspace_id, name)
        SELECT id, '{TEAM_GROUP}' FROM workspace
        ON CONFLICT (workspace_id, lower(name)) DO NOTHING
    """)
    op.execute("ALTER TABLE node_group FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # The team group stays: it may hold members' nodes and is ordinary workspace data.
    op.execute("DROP TABLE member_node")
    op.execute("ALTER TABLE task DROP COLUMN event_id")
    op.execute("ALTER TABLE node DROP COLUMN event_status")
    op.execute("ALTER TABLE node_type DROP COLUMN is_event")
