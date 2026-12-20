"""Actionable tasks: a kind, a second record and the missing property keys.

- ``task.kind``: ``general`` (default), ``confirm_event`` (a planned event's "Confirm: ..."
  task), ``same_records`` (an import's possible duplicate: ``related_node_id`` is the file's
  record, ``other_node_id`` the record it may be the same as) or ``missing_fields`` (an import's
  record that lacks required fields, listed by property key in ``missing_keys``).
- ``task.other_node_id``: the second record of a ``same_records`` task (set to NULL when that
  node is deleted, like ``related_node_id``).
- ``task.missing_keys``: property keys (never values).

Backfill, best effort and always within one workspace: event tasks become ``confirm_event``;
"Check whether A and B are the same T" titles become ``same_records`` when A and B each match
exactly one active node of type T (case-insensitive; when A and B are the same name and exactly
two nodes match, the newer one is the file's record); "Complete X: add L1, L2" titles with a
related node become ``missing_fields`` with the keys of that type's properties labelled L1, L2.
Anything else stays ``general``. Versions are not bumped (no user-visible change).

The app role's table-wide UPDATE grant on ``task`` (0027) covers the new columns; the
``task_update`` policy (editors) is unchanged.

Revision ID: 0043_task_kinds
Revises: 0042_group_categories
"""

from alembic import op

revision = "0043_task_kinds"
down_revision = "0042_group_categories"
branch_labels = None
depends_on = None

# Tables the owner reads or writes during the backfill (FORCE RLS would hide their rows).
BACKFILL_TABLES = ("task", "node", "node_type", "property_def")

SAME_TITLE = "^Check whether (.+) and (.+) are the same (.+)$"
MISSING_TITLE = "^Complete (.+): add (.+)$"

BACKFILL_SQL = (
    "UPDATE task SET kind = 'confirm_event' WHERE event_id IS NOT NULL AND kind = 'general'",
    f"""
    WITH m AS (
        SELECT t.workspace_id, t.id, regexp_match(t.title, '{SAME_TITLE}') AS g
        FROM task t
        WHERE t.kind = 'general' AND t.event_id IS NULL AND t.title ~ '{SAME_TITLE}'
    ), c AS (
        SELECT m.workspace_id, m.id, lower(m.g[1]) = lower(m.g[2]) AS same_name,
            ARRAY(
                SELECT n.id FROM node n JOIN node_type nt
                    ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id
                WHERE n.workspace_id = m.workspace_id AND n.lifecycle = 'active'
                  AND lower(nt.label) = lower(m.g[3]) AND lower(n.display_name) = lower(m.g[1])
                ORDER BY n.created_at DESC, n.id
            ) AS a,
            ARRAY(
                SELECT n.id FROM node n JOIN node_type nt
                    ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id
                WHERE n.workspace_id = m.workspace_id AND n.lifecycle = 'active'
                  AND lower(nt.label) = lower(m.g[3]) AND lower(n.display_name) = lower(m.g[2])
                ORDER BY n.created_at DESC, n.id
            ) AS b
        FROM m
    ), picked AS (
        SELECT workspace_id, id,
            a[1] AS related,
            CASE WHEN same_name THEN a[2] ELSE b[1] END AS other
        FROM c
        WHERE (NOT same_name AND cardinality(a) = 1 AND cardinality(b) = 1 AND a[1] <> b[1])
           OR (same_name AND cardinality(a) = 2)
    )
    UPDATE task t SET kind = 'same_records', related_node_id = p.related,
        other_node_id = p.other
    FROM picked p
    WHERE t.workspace_id = p.workspace_id AND t.id = p.id
    """,
    f"""
    WITH m AS (
        SELECT t.workspace_id, t.id, n.node_type_id,
            ARRAY(SELECT lower(btrim(x)) FROM unnest(string_to_array(
                (regexp_match(t.title, '{MISSING_TITLE}'))[2], ',')) AS x) AS labels
        FROM task t JOIN node n ON n.workspace_id = t.workspace_id AND n.id = t.related_node_id
        WHERE t.kind = 'general' AND t.event_id IS NULL AND t.title ~ '{MISSING_TITLE}'
    ), k AS (
        SELECT m.workspace_id, m.id, ARRAY(
            SELECT pd.key FROM property_def pd
            WHERE pd.workspace_id = m.workspace_id AND pd.node_type_id = m.node_type_id
              AND pd.deprecated_at IS NULL AND lower(pd.label) = ANY(m.labels)
            ORDER BY pd.key
        ) AS keys
        FROM m
    )
    UPDATE task t SET kind = 'missing_fields', missing_keys = k.keys
    FROM k
    WHERE t.workspace_id = k.workspace_id AND t.id = k.id AND cardinality(k.keys) > 0
    """,
)


def upgrade() -> None:
    op.execute("""
        ALTER TABLE task
            ADD COLUMN kind text NOT NULL DEFAULT 'general'
                CHECK (kind IN ('general', 'confirm_event', 'same_records', 'missing_fields')),
            ADD COLUMN other_node_id uuid,
            ADD COLUMN missing_keys text[] NOT NULL DEFAULT '{}',
            ADD CONSTRAINT task_other_node_fk FOREIGN KEY (workspace_id, other_node_id)
                REFERENCES node(workspace_id, id) ON DELETE SET NULL (other_node_id)
    """)
    op.execute("CREATE INDEX task_other_node_idx ON task(workspace_id, other_node_id)")
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    for statement in BACKFILL_SQL:
        op.execute(statement)
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    op.execute("DROP INDEX task_other_node_idx")
    op.execute(
        "ALTER TABLE task DROP CONSTRAINT task_other_node_fk, DROP COLUMN missing_keys, "
        "DROP COLUMN other_node_id, DROP COLUMN kind"
    )
