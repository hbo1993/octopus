"""Workspace tasks can be assigned to people and linked to graph records."""

from alembic import op

revision = "0027_tasks"
down_revision = "0026_opportunity_details"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
EDITOR = (
    f"{MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
    f"AND m.user_id = {UID} AND m.role IN ('admin', 'editor'))"
)


def upgrade() -> None:
    op.execute("""
        CREATE TABLE task (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
            status text NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'archived')),
            due_on date,
            assignee_id uuid,
            related_node_id uuid,
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, assignee_id) REFERENCES node(workspace_id, id)
                ON DELETE SET NULL (assignee_id),
            FOREIGN KEY (workspace_id, related_node_id) REFERENCES node(workspace_id, id)
                ON DELETE SET NULL (related_node_id)
        )
    """)
    op.execute("CREATE INDEX task_assignee_idx ON task(workspace_id, assignee_id)")
    op.execute("CREATE INDEX task_related_node_idx ON task(workspace_id, related_node_id)")
    op.execute("ALTER TABLE task ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE task FORCE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY task_read ON task FOR SELECT TO octopus_app USING ({MEMBER})")
    op.execute(f"CREATE POLICY task_insert ON task FOR INSERT TO octopus_app WITH CHECK ({EDITOR})")
    op.execute(
        f"CREATE POLICY task_update ON task FOR UPDATE TO octopus_app USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE ON task TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE task")
