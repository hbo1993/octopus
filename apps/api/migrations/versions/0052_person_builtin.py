"""Person becomes a built-in type, Company a built-in group category, and properties get a
"Text list" datatype (product owner, 2026-12-25).

- ``property_def.datatype`` accepts ``text_list``: a list of short texts (e.g. responsibilities).
- ``node_type.is_person``: at most one active Person type per workspace. It always has power /
  interest and notes, applies to the Company category, and carries the fields Title (shown under
  the name), Responsibilities, Start date and Profile.
- ``group_category.built_in``: ``company`` marks the workspace's Company category.

Each workspace's existing people type is converted, keeping every record and value: the active
type keyed or labelled "person", else the oldest active type with power / interest. Missing
fields are added empty; an existing short-text job title or role field is reused as the Title.
A workspace without such a type gets a new Person type. The category named "Company" becomes the
built-in one (one is created when missing). Downgrade drops the flags and the column check; the
added fields and the converted settings stay (their values may hold data).

Revision ID: 0052_person_builtin
Revises: 0051_event_milestone_description
"""

from alembic import op

revision = "0052_person_builtin"
down_revision = "0051_event_milestone_description"
branch_labels = None
depends_on = None

DATATYPES = (
    "'short_text', 'long_text', 'number', 'percentage', 'money', 'boolean', 'date', "
    "'date_range', 'single_select', 'multi_select', 'url', 'user_ref'"
)
BACKFILL_TABLES = ("node_type", "property_def", "group_category", "workspace")
# Short-text fields that already hold a person's job title.
TITLE_KEYS = "'title', 'job_title', 'role', 'position', 'function', 'job'"


def upgrade() -> None:
    op.execute("ALTER TABLE property_def DROP CONSTRAINT property_def_datatype_check")
    op.execute(
        "ALTER TABLE property_def ADD CONSTRAINT property_def_datatype_check "
        f"CHECK (datatype IN ({DATATYPES}, 'text_list'))"
    )
    op.execute("ALTER TABLE node_type ADD COLUMN is_person boolean NOT NULL DEFAULT false")
    op.execute("ALTER TABLE group_category ADD COLUMN built_in text CHECK (built_in = 'company')")
    op.execute(
        "CREATE UNIQUE INDEX group_category_built_in ON group_category (workspace_id, built_in) "
        "WHERE built_in IS NOT NULL"
    )
    # The backfill spans every workspace: row security is lifted for it, as in 0048.
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute(
        f"""
        DO $$
        DECLARE
          w record;
          person uuid;
          company uuid;
          title uuid;
          f record;
          n int;
        BEGIN
          FOR w IN SELECT id, created_by FROM workspace LOOP
            SELECT id INTO person FROM node_type
              WHERE workspace_id = w.id AND archived_at IS NULL
                AND NOT (is_event OR is_milestone OR is_association)
                AND (key = 'person' OR lower(label) = 'person')
              ORDER BY created_at, id LIMIT 1;
            IF person IS NULL THEN
              SELECT id INTO person FROM node_type
                WHERE workspace_id = w.id AND archived_at IS NULL AND has_power_interest
                  AND NOT (is_event OR is_milestone OR is_association)
                ORDER BY created_at, id LIMIT 1;
            END IF;
            IF person IS NULL THEN
              INSERT INTO node_type (workspace_id, key, label, icon, created_by, updated_by)
              VALUES (w.id,
                      CASE WHEN EXISTS (SELECT 1 FROM node_type t
                                        WHERE t.workspace_id = w.id AND t.key = 'person')
                           THEN 'person_' || left(replace(gen_random_uuid()::text, '-', ''), 8)
                           ELSE 'person' END,
                      'Person', 'user', w.created_by, w.created_by)
              RETURNING id INTO person;
            END IF;
            UPDATE node_type SET is_person = true, has_power_interest = true, has_notes = true
              WHERE workspace_id = w.id AND id = person;

            SELECT id INTO title FROM property_def
              WHERE workspace_id = w.id AND node_type_id = person AND datatype = 'short_text'
                AND key IN ({TITLE_KEYS})
              ORDER BY array_position(ARRAY[{TITLE_KEYS}], key) LIMIT 1;
            SELECT count(*) INTO n FROM property_def
              WHERE workspace_id = w.id AND node_type_id = person;
            FOR f IN SELECT * FROM (VALUES (1, 'title', 'Title', 'short_text'),
                                           (2, 'responsibilities', 'Responsibilities', 'text_list'),
                                           (3, 'start_date', 'Start date', 'date'),
                                           (4, 'profile', 'Profile', 'long_text'))
                     AS v(ord, key, label, datatype) LOOP
              CONTINUE WHEN f.key = 'title' AND title IS NOT NULL;
              CONTINUE WHEN EXISTS (SELECT 1 FROM property_def
                                    WHERE workspace_id = w.id AND node_type_id = person
                                      AND key = f.key);
              INSERT INTO property_def (workspace_id, node_type_id, key, label, datatype,
                                        display_order, created_by, updated_by)
              VALUES (w.id, person, f.key, f.label, f.datatype, n + f.ord,
                      w.created_by, w.created_by);
            END LOOP;
            SELECT coalesce(title, (SELECT id FROM property_def WHERE workspace_id = w.id
                                      AND node_type_id = person AND key = 'title'
                                      AND datatype = 'short_text'))
              INTO title;
            UPDATE node_type SET secondary_display_property_id = title
              WHERE workspace_id = w.id AND id = person AND secondary_display_property_id IS NULL;

            SELECT id INTO company FROM group_category
              WHERE workspace_id = w.id AND lower(name) = 'company';
            IF company IS NULL THEN
              INSERT INTO group_category (workspace_id, name, position)
              VALUES (w.id, 'Company', (SELECT coalesce(max(position) + 1, 0)
                                        FROM group_category WHERE workspace_id = w.id))
              RETURNING id INTO company;
            END IF;
            UPDATE group_category
              SET built_in = 'company',
                  node_type_ids = CASE WHEN person = ANY (node_type_ids) THEN node_type_ids
                                       ELSE array_append(node_type_ids, person) END
              WHERE workspace_id = w.id AND id = company;
            UPDATE workspace SET ontology_revision = ontology_revision + 1 WHERE id = w.id;
          END LOOP;
        END $$;
        """
    )
    for table in BACKFILL_TABLES:
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # Text lists become long texts, one item per line, so no value is lost.
    for table in ("property_def", "property_value"):
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    op.execute(
        """
        UPDATE property_value v
        SET value = to_jsonb((SELECT string_agg(item, E'\\n')
                              FROM jsonb_array_elements_text(v.value) AS item))
        FROM property_def p
        WHERE p.workspace_id = v.workspace_id AND p.id = v.property_def_id
          AND p.datatype = 'text_list' AND jsonb_typeof(v.value) = 'array'
        """
    )
    op.execute("UPDATE property_def SET datatype = 'long_text' WHERE datatype = 'text_list'")
    for table in ("property_def", "property_value"):
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
    op.execute("DROP INDEX group_category_built_in")
    op.execute("ALTER TABLE group_category DROP COLUMN built_in")
    op.execute("ALTER TABLE node_type DROP COLUMN is_person")
    op.execute("ALTER TABLE property_def DROP CONSTRAINT property_def_datatype_check")
    op.execute(
        "ALTER TABLE property_def ADD CONSTRAINT property_def_datatype_check "
        f"CHECK (datatype IN ({DATATYPES}))"
    )
