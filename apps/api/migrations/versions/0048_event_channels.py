"""Event channels: events are interactions (product owner, 2026-12-21; ADR-0026).

- ``event_channel``: a per-workspace, administrator-managed list of channels (name, icon key,
  position, ``archived_at``). Every workspace gets Meeting, Call, Email, Chat and Workshop.
  Archiving never touches the events that hold the channel.
- ``node.event_channel_id`` (nullable; composite FK, so a channel of another workspace can never
  be stored). The commands accept it on event types only.
- Event types get notes (``has_notes = true``).
- Conversion of a custom "Interaction" type (``CONVERSION_SQL``): for each workspace with an
  active, non-built-in, non-association node type whose key or label is "interaction", every
  record of that type becomes a confirmed event of the workspace's event type, dated by its
  existing business date or else its creation day (UTC). Nothing is deleted:

  * the node keeps its id, so relationships, notes, evidence, aliases and history stay attached;
  * property values move (same rows, same ids) onto property definitions of the event type: an
    event property with the same key, datatype, options and temporality is reused, otherwise the
    definition is copied to the event type (a key that is taken gets a short suffix); copies are
    never required, so no event turns into a draft;
  * relationship types that list the old type as an allowed endpoint also allow the event type;
  * each active converted record gets an open task "Give the date of <name>", assigned to the
    workspace creator's own node when they have one;
  * the old type is archived (not deleted), which also makes the conversion run only once.

Downgrade drops the channel column and table; converted records stay events.

Revision ID: 0048_event_channels
Revises: 0047_important_flags
"""

from alembic import op

revision = "0048_event_channels"
down_revision = "0047_important_flags"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
ADMIN = (
    f"workspace_id = {WS} AND EXISTS (SELECT 1 FROM membership m "
    f"WHERE m.workspace_id = {WS} AND m.user_id = {UID} AND m.role = 'admin')"
)

# (name, icon key from fixtures/validation/icon_keys.json, position). Also seeded for new
# workspaces by octopus.modules.graph.channels.DEFAULT_CHANNELS.
DEFAULT_CHANNELS = (
    ("Meeting", "users", 0),
    ("Call", "phone", 1),
    ("Email", "mail", 2),
    ("Chat", "message-square", 3),
    ("Workshop", "lightbulb", 4),
)

# Tables the owner reads or writes during the backfill (FORCE RLS would hide their rows).
BACKFILL_TABLES = (
    "workspace",
    "node_type",
    "node",
    "property_def",
    "property_value",
    "relationship_type",
    "task",
    "member_node",
    "graph_revision",  # the replay trigger records the converted nodes' new business date
)

# The conversion, as plain statements so a test can run it again on seeded data. Run as the
# owner with FORCE RLS lifted on BACKFILL_TABLES. No bind parameters.
CONVERSION_SQL: tuple[str, ...] = (
    """
    CREATE TEMP TABLE _conv_type AS
    SELECT t.workspace_id, t.id AS old_type, (
        SELECT e.id FROM node_type e
        WHERE e.workspace_id = t.workspace_id AND e.is_event
        ORDER BY (e.archived_at IS NULL) DESC, (e.key = 'event') DESC, e.created_at, e.id
        LIMIT 1
    ) AS event_type
    FROM node_type t
    WHERE t.archived_at IS NULL AND NOT t.is_event AND NOT t.is_milestone
      AND NOT t.is_association
      AND (lower(t.key) IN ('interaction', 'interactions')
           OR lower(btrim(t.label)) IN ('interaction', 'interactions'))
    """,
    "DELETE FROM _conv_type WHERE event_type IS NULL",
    """
    CREATE TEMP TABLE _conv_node AS
    SELECT n.workspace_id, n.id, n.display_name, n.lifecycle
    FROM node n JOIN _conv_type c ON c.workspace_id = n.workspace_id AND c.old_type = n.node_type_id
    """,
    # Definitions of the old type that hold any value (any lifecycle): reuse an identical event
    # property, otherwise copy the definition to the event type.
    """
    CREATE TEMP TABLE _conv_def AS
    SELECT d.workspace_id, d.id AS old_def, c.event_type, d.key, (
        SELECT e.id FROM property_def e
        WHERE e.workspace_id = d.workspace_id AND e.node_type_id = c.event_type
          AND e.key = d.key AND e.datatype = d.datatype AND e.is_temporal = d.is_temporal
          AND e.options IS NOT DISTINCT FROM d.options
        LIMIT 1
    ) AS reuse, gen_random_uuid() AS new_def,
    -- Two converted types of one workspace may share a key: their copies must not clash.
    count(*) OVER (PARTITION BY d.workspace_id, c.event_type, d.key) AS same_key
    FROM property_def d
    JOIN _conv_type c ON c.workspace_id = d.workspace_id AND c.old_type = d.node_type_id
    WHERE EXISTS (SELECT 1 FROM property_value v
                  WHERE v.workspace_id = d.workspace_id AND v.property_def_id = d.id)
    """,
    """
    CREATE TEMP TABLE _conv_pd AS
    SELECT pd.* FROM property_def pd
    JOIN _conv_def m ON m.workspace_id = pd.workspace_id AND m.old_def = pd.id
    WHERE m.reuse IS NULL
    """,
    """
    UPDATE _conv_pd p SET id = m.new_def, node_type_id = m.event_type,
        required_for_complete = false, version = 1,
        display_order = NULL, created_at = now(), updated_at = now(),
        key = CASE WHEN m.same_key > 1 OR EXISTS (
                SELECT 1 FROM property_def e WHERE e.workspace_id = m.workspace_id
                  AND e.node_type_id = m.event_type AND e.key = m.key)
            THEN left(m.key, 50) || '_' || left(md5(m.old_def::text), 8)
            ELSE m.key END
    FROM _conv_def m WHERE m.workspace_id = p.workspace_id AND m.old_def = p.id
    """,
    "INSERT INTO property_def SELECT * FROM _conv_pd",
    # One statement: the node's type and its values' type change together, so the composite
    # foreign keys (checked at the end of the statement) always hold.
    """
    WITH moved AS (
        UPDATE node n SET node_type_id = c.event_type,
            starts_on = coalesce(n.starts_on, CAST(n.created_at AT TIME ZONE 'UTC' AS date)),
            event_status = 'confirmed', version = n.version + 1, updated_at = now()
        FROM _conv_type c
        WHERE n.workspace_id = c.workspace_id AND n.node_type_id = c.old_type
        RETURNING n.id
    )
    UPDATE property_value v SET node_type_id = m.event_type,
        property_def_id = coalesce(m.reuse, m.new_def)
    FROM _conv_def m
    WHERE v.workspace_id = m.workspace_id AND v.property_def_id = m.old_def
    """,
    """
    UPDATE relationship_type r SET source_types = array_append(r.source_types, c.event_type),
        version = r.version + 1
    FROM _conv_type c
    WHERE r.workspace_id = c.workspace_id AND r.source_types IS NOT NULL
      AND c.old_type = ANY(r.source_types) AND NOT c.event_type = ANY(r.source_types)
    """,
    """
    UPDATE relationship_type r SET target_types = array_append(r.target_types, c.event_type),
        version = r.version + 1
    FROM _conv_type c
    WHERE r.workspace_id = c.workspace_id AND r.target_types IS NOT NULL
      AND c.old_type = ANY(r.target_types) AND NOT c.event_type = ANY(r.target_types)
    """,
    """
    INSERT INTO task (workspace_id, title, status, assignee_id, related_node_id, kind)
    SELECT n.workspace_id, left('Give the date of ' || n.display_name, 200), 'open',
        (SELECT mn.node_id FROM member_node mn JOIN workspace w ON w.id = mn.workspace_id
         WHERE mn.workspace_id = n.workspace_id AND mn.user_id = w.created_by),
        n.id, 'general'
    FROM _conv_node n WHERE n.lifecycle = 'active'
    """,
    """
    UPDATE node_type t SET archived_at = now(), version = t.version + 1, updated_at = now()
    FROM _conv_type c WHERE t.workspace_id = c.workspace_id AND t.id = c.old_type
    """,
    """
    UPDATE workspace w SET ontology_revision = ontology_revision + 1
    WHERE w.id IN (SELECT workspace_id FROM _conv_type)
    """,
    "DROP TABLE _conv_pd, _conv_def, _conv_node, _conv_type",
)


def upgrade() -> None:
    op.execute("""
        CREATE TABLE event_channel (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
            icon_key text NOT NULL CHECK (length(icon_key) BETWEEN 1 AND 64),
            position integer NOT NULL DEFAULT 0,
            archived_at timestamptz,
            version integer NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (workspace_id, id)
        )
    """)
    op.execute(
        "CREATE UNIQUE INDEX event_channel_name ON event_channel (workspace_id, lower(name))"
    )
    op.execute("ALTER TABLE node ADD COLUMN event_channel_id uuid")
    op.execute("""
        ALTER TABLE node ADD CONSTRAINT node_event_channel_fk
            FOREIGN KEY (workspace_id, event_channel_id) REFERENCES event_channel(workspace_id, id)
    """)
    op.execute(
        "CREATE INDEX node_event_channel_idx ON node (workspace_id, event_channel_id) "
        "WHERE event_channel_id IS NOT NULL"
    )

    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    values = ", ".join(f"('{name}', '{icon}', {pos})" for name, icon, pos in DEFAULT_CHANNELS)
    op.execute(f"""
        INSERT INTO event_channel (workspace_id, name, icon_key, position)
        SELECT w.id, v.name, v.icon, v.pos FROM workspace w
        CROSS JOIN (VALUES {values}) AS v(name, icon, pos)
    """)
    op.execute("UPDATE node_type SET has_notes = true WHERE is_event AND NOT has_notes")
    for statement in CONVERSION_SQL:
        op.execute(statement)
    op.execute("UPDATE workspace SET ontology_revision = ontology_revision + 1")
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")

    op.execute("ALTER TABLE event_channel ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE event_channel FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY event_channel_read ON event_channel FOR SELECT TO octopus_app "
        f"USING ({MEMBER})"
    )
    op.execute(
        "CREATE POLICY event_channel_insert ON event_channel FOR INSERT TO octopus_app "
        f"WITH CHECK ({MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
        f"AND m.user_id = {UID} AND m.role = 'admin'))"
    )
    op.execute(
        "CREATE POLICY event_channel_update ON event_channel FOR UPDATE TO octopus_app "
        f"USING ({ADMIN}) WITH CHECK ({ADMIN})"
    )
    op.execute(
        "CREATE POLICY event_channel_owner ON event_channel FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT ON event_channel TO octopus_app")
    op.execute(
        "GRANT UPDATE (name, icon_key, position, archived_at, version, updated_at) "
        "ON event_channel TO octopus_app"
    )


def downgrade() -> None:
    # Converted records stay events and event types keep notes: ordinary workspace data now.
    op.execute("DROP INDEX node_event_channel_idx")
    op.execute("ALTER TABLE node DROP CONSTRAINT node_event_channel_fk")
    op.execute("ALTER TABLE node DROP COLUMN event_channel_id")
    op.execute("DROP TABLE event_channel")
