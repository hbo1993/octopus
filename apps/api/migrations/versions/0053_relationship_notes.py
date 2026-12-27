"""Notes on relationships (ADR-0021, extended).

- ``relationship_note``: one note on one relationship instance: text, claim type (``fact``,
  ``observation`` or ``assumption``), author and dates. Archived (removed), never deleted by the
  app; it goes with its relationship when that is permanently deleted. Same row-level security as
  ``node_note``: members read, editors write, scoped to the workspace.

Revision ID: 0053_relationship_notes
Revises: 0052_person_builtin
"""

from alembic import op

revision = "0053_relationship_notes"
down_revision = "0052_person_builtin"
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
        CREATE TABLE relationship_note (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            relationship_id uuid NOT NULL,
            body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
            claim_type text NOT NULL
                CHECK (claim_type IN ('fact', 'observation', 'assumption')),
            lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active', 'archived')),
            created_by uuid NOT NULL REFERENCES user_account(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_by uuid NOT NULL REFERENCES user_account(id),
            updated_at timestamptz NOT NULL DEFAULT now(),
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, relationship_id)
                REFERENCES relationship(workspace_id, id) ON DELETE CASCADE
        )
    """)
    op.execute(
        "CREATE INDEX relationship_note_rel_idx "
        "ON relationship_note(workspace_id, relationship_id, created_at)"
    )
    op.execute("ALTER TABLE relationship_note ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE relationship_note FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY relationship_note_read ON relationship_note FOR SELECT TO octopus_app "
        f"USING ({MEMBER})"
    )
    op.execute(
        "CREATE POLICY relationship_note_insert ON relationship_note FOR INSERT TO octopus_app "
        f"WITH CHECK ({EDITOR})"
    )
    op.execute(
        "CREATE POLICY relationship_note_update ON relationship_note FOR UPDATE TO octopus_app "
        f"USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute(
        "CREATE POLICY relationship_note_owner ON relationship_note FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE ON relationship_note TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE relationship_note")
