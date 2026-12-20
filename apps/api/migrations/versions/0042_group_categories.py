"""Group categories, built-in Event and Milestone types, and per-type "can have" flags.

- ``group_category``: a named category (e.g. "Company") with the node types it applies to
  (``node_type_ids``). Its values are the existing ``node_group`` rows (``category_id``, NOT NULL).
  A record holds at most one value per category; the API refuses new violations and keeps
  records that already hold several (no data is lost). Power & interest stays stored on
  ``node.power_interest`` / ``node_type.has_power_interest`` and is presented by the API as a
  built-in category.
- Backfill: every workspace gets a "Company" category holding all its groups, applying to the
  types of active or archived nodes with any group plus the types of member nodes.
- Every workspace without an event type gets one (key ``event``), and likewise a milestone type
  (key ``milestone``). Existing duplicates stay untouched.
- ``node_type.can_have_events`` / ``can_have_milestones`` (default true): links from events or
  milestones to records of the type are refused when off. Existing links are never touched.

Revision ID: 0042_group_categories
Revises: 0041_import_create_state
"""

from alembic import op

revision = "0042_group_categories"
down_revision = "0041_import_create_state"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
ADMIN = (
    f"workspace_id = {WS} AND EXISTS (SELECT 1 FROM membership m "
    f"WHERE m.workspace_id = {WS} AND m.user_id = {UID} AND m.role = 'admin')"
)
COMPANY = "Company"
# Tables the owner reads or writes during the backfill (FORCE RLS would hide their rows).
_BACKFILL_TABLES = ("workspace", "node_type", "node", "member_node", "node_group")


def _seed_built_in(flag: str, key: str, label: str, icon: str) -> None:
    op.execute(f"""
        INSERT INTO node_type (workspace_id, key, label, icon, {flag}, created_by, updated_by)
        SELECT w.id,
               CASE WHEN NOT EXISTS (SELECT 1 FROM node_type t WHERE t.workspace_id = w.id
                                     AND t.key = '{key}') THEN '{key}'
                    WHEN NOT EXISTS (SELECT 1 FROM node_type t WHERE t.workspace_id = w.id
                                     AND t.key = 'built_in_{key}') THEN 'built_in_{key}'
                    -- Both keys taken: a unique suffix, so the migration never aborts.
                    ELSE 'built_in_{key}_' || left(replace(gen_random_uuid()::text, '-', ''), 8)
               END,
               '{label}', '{icon}', true, w.created_by, w.created_by
        FROM workspace w
        WHERE NOT EXISTS (SELECT 1 FROM node_type t WHERE t.workspace_id = w.id AND t.{flag})
    """)


def upgrade() -> None:
    op.execute(
        "ALTER TABLE node_type ADD COLUMN can_have_events boolean NOT NULL DEFAULT true, "
        "ADD COLUMN can_have_milestones boolean NOT NULL DEFAULT true"
    )
    op.execute("""
        CREATE TABLE group_category (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
            node_type_ids uuid[] NOT NULL DEFAULT '{}',
            position integer NOT NULL DEFAULT 0,
            version integer NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (workspace_id, id)
        )
    """)
    op.execute(
        "CREATE UNIQUE INDEX group_category_name ON group_category (workspace_id, lower(name))"
    )
    op.execute("ALTER TABLE node_group ADD COLUMN category_id uuid")

    for table in _BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute(f"""
        INSERT INTO group_category (workspace_id, name, node_type_ids)
        SELECT w.id, '{COMPANY}', ARRAY(
            SELECT n.node_type_id FROM node n
            WHERE n.workspace_id = w.id AND cardinality(n.groups) > 0
              AND n.lifecycle IN ('active', 'archived')
            UNION
            SELECT n.node_type_id FROM member_node m
            JOIN node n ON n.workspace_id = m.workspace_id AND n.id = m.node_id
            WHERE m.workspace_id = w.id
        )
        FROM workspace w
    """)
    op.execute("""
        UPDATE node_group g SET category_id = c.id FROM group_category c
        WHERE c.workspace_id = g.workspace_id AND lower(c.name) = 'company'
    """)
    _seed_built_in("is_event", "event", "Event", "calendar")
    _seed_built_in("is_milestone", "milestone", "Milestone", "flag")
    op.execute("UPDATE workspace SET ontology_revision = ontology_revision + 1")
    for table in _BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")

    op.execute("ALTER TABLE node_group ALTER COLUMN category_id SET NOT NULL")
    op.execute("""
        ALTER TABLE node_group ADD CONSTRAINT node_group_category_fk
            FOREIGN KEY (workspace_id, category_id) REFERENCES group_category(workspace_id, id)
    """)
    op.execute("CREATE INDEX node_group_category_idx ON node_group (workspace_id, category_id)")

    op.execute("ALTER TABLE group_category ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE group_category FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY group_category_read ON group_category FOR SELECT TO octopus_app "
        f"USING ({MEMBER})"
    )
    op.execute(
        "CREATE POLICY group_category_insert ON group_category FOR INSERT TO octopus_app "
        f"WITH CHECK ({MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
        f"AND m.user_id = {UID} AND m.role = 'admin'))"
    )
    op.execute(
        "CREATE POLICY group_category_update ON group_category FOR UPDATE TO octopus_app "
        f"USING ({ADMIN}) WITH CHECK ({ADMIN})"
    )
    op.execute(
        "CREATE POLICY group_category_owner ON group_category FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT ON group_category TO octopus_app")
    op.execute(
        "GRANT UPDATE (name, node_type_ids, position, version) ON group_category TO octopus_app"
    )
    op.execute("GRANT UPDATE (category_id) ON node_group TO octopus_app")


def downgrade() -> None:
    # The seeded Event and Milestone types stay: they are ordinary workspace data.
    op.execute("REVOKE UPDATE (category_id) ON node_group FROM octopus_app")
    op.execute("DROP INDEX node_group_category_idx")
    op.execute("ALTER TABLE node_group DROP CONSTRAINT node_group_category_fk")
    op.execute("ALTER TABLE node_group DROP COLUMN category_id")
    op.execute("DROP TABLE group_category")
    op.execute("ALTER TABLE node_type DROP COLUMN can_have_milestones, DROP COLUMN can_have_events")
