"""Notes on nodes (ADR-0021).

- ``node_type.has_notes`` (default false): records of the type can hold notes. Turning it off hides
  notes without deleting them.
- ``node_note``: one note on one node: text, claim type (``fact``, ``observation`` or
  ``assumption``), an optional personal-data marker (display only), author and dates. Archived,
  never deleted, by undo.
- ``node_note_revision``: append-only, the text and fields a note had before each edit. The audit
  event of an edit records only IDs and field keys.

Revision ID: 0037_notes
Revises: 0036_milestones
"""

from alembic import op

revision = "0037_notes"
down_revision = "0036_milestones"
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
    op.execute("ALTER TABLE node_type ADD COLUMN has_notes boolean NOT NULL DEFAULT false")
    op.execute("""
        CREATE TABLE node_note (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            node_id uuid NOT NULL,
            body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
            claim_type text NOT NULL
                CHECK (claim_type IN ('fact', 'observation', 'assumption')),
            personal boolean NOT NULL DEFAULT false,
            lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active', 'archived')),
            created_by uuid NOT NULL REFERENCES user_account(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_by uuid NOT NULL REFERENCES user_account(id),
            updated_at timestamptz NOT NULL DEFAULT now(),
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE
        )
    """)
    op.execute("CREATE INDEX node_note_node_idx ON node_note(workspace_id, node_id, created_at)")
    op.execute("""
        CREATE TABLE node_note_revision (
            workspace_id uuid NOT NULL,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            note_id uuid NOT NULL,
            body text NOT NULL,
            claim_type text NOT NULL,
            personal boolean NOT NULL,
            note_version integer NOT NULL,
            replaced_by uuid NOT NULL REFERENCES user_account(id),
            replaced_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, note_id) REFERENCES node_note(workspace_id, id)
                ON DELETE CASCADE
        )
    """)
    for table in ("node_note", "node_note_revision"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY {table}_read ON {table} FOR SELECT TO octopus_app USING ({MEMBER})"
        )
        op.execute(
            f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO octopus_app "
            f"WITH CHECK ({EDITOR})"
        )
        op.execute(
            f"CREATE POLICY {table}_owner ON {table} FOR ALL TO octopus_owner "
            f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
        )
    op.execute(
        f"CREATE POLICY node_note_update ON node_note FOR UPDATE TO octopus_app "
        f"USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE ON node_note TO octopus_app")
    # Revisions are append-only: no UPDATE or DELETE grant.
    op.execute("GRANT SELECT, INSERT ON node_note_revision TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE node_note_revision")
    op.execute("DROP TABLE node_note")
    op.execute("ALTER TABLE node_type DROP COLUMN has_notes")
