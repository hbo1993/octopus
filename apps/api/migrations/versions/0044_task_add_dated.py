"""Task kind ``add_dated``: an event or milestone the import could not add without a date.

- ``task.kind`` accepts ``add_dated``.
- ``task.draft`` (jsonb, set exactly for ``add_dated`` tasks): what is needed to add the record
  later, ``{name, node_type_id, links: [{node_id, relationship_type_key, direction}]}``. Node IDs
  are validated in the task's workspace when the task is created; the API only ever exposes and
  uses the links whose node is still an active node of the same workspace.

Backfill, per workspace: open legacy ``general`` tasks titled "Add the event|milestone NAME with
its date (not in FILE)" become ``add_dated`` with ``{name: NAME, node_type_id: the workspace's
active event (or milestone) type, links: []}`` (the built-in key ``event``/``milestone`` first).
A workspace without such a type keeps the task ``general``. Versions are not bumped.

The app role's table-wide UPDATE grant on ``task`` (0027) covers the new column.

Revision ID: 0044_task_add_dated
Revises: 0043_task_kinds
"""

from alembic import op

revision = "0044_task_add_dated"
down_revision = "0043_task_kinds"
branch_labels = None
depends_on = None

# Tables the owner reads or writes during the backfill (FORCE RLS would hide their rows).
BACKFILL_TABLES = ("task", "node_type")

DATED_TITLE = r"^Add the (event|milestone) (.+) with its date \(not in .+\)$"

BACKFILL_SQL = (
    f"""
    WITH m AS (
        SELECT t.workspace_id, t.id, regexp_match(t.title, '{DATED_TITLE}') AS g
        FROM task t
        WHERE t.kind = 'general' AND t.event_id IS NULL AND t.related_node_id IS NULL
          AND t.title ~ '{DATED_TITLE}'
    ), p AS (
        SELECT m.workspace_id, m.id, btrim(m.g[2]) AS name, (
            SELECT nt.id FROM node_type nt
            WHERE nt.workspace_id = m.workspace_id AND nt.archived_at IS NULL
              AND CASE WHEN m.g[1] = 'event' THEN nt.is_event ELSE nt.is_milestone END
            ORDER BY (nt.key = m.g[1]) DESC, nt.created_at, nt.id
            LIMIT 1
        ) AS type_id
        FROM m
    )
    UPDATE task t SET kind = 'add_dated', draft = jsonb_build_object(
        'name', p.name, 'node_type_id', p.type_id, 'links', '[]'::jsonb)
    FROM p
    WHERE t.workspace_id = p.workspace_id AND t.id = p.id AND p.type_id IS NOT NULL
      AND char_length(p.name) BETWEEN 1 AND 200
    """,
)


def upgrade() -> None:
    op.execute("""
        ALTER TABLE task
            DROP CONSTRAINT task_kind_check,
            ADD CONSTRAINT task_kind_check CHECK (
                kind IN ('general', 'confirm_event', 'same_records', 'missing_fields',
                         'add_dated')),
            ADD COLUMN draft jsonb
    """)
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    for statement in BACKFILL_SQL:
        op.execute(statement)
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute(
        "ALTER TABLE task ADD CONSTRAINT task_draft_kind "
        "CHECK ((kind = 'add_dated') = (draft IS NOT NULL))"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE task DROP CONSTRAINT task_draft_kind")
    op.execute("ALTER TABLE task NO FORCE ROW LEVEL SECURITY")
    op.execute("UPDATE task SET kind = 'general' WHERE kind = 'add_dated'")
    op.execute("ALTER TABLE task FORCE ROW LEVEL SECURITY")
    op.execute("""
        ALTER TABLE task
            DROP COLUMN draft,
            DROP CONSTRAINT task_kind_check,
            ADD CONSTRAINT task_kind_check CHECK (
                kind IN ('general', 'confirm_event', 'same_records', 'missing_fields'))
    """)
