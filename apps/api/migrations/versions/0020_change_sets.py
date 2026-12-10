"""Workspace-scoped proposals and their applied or compensating records.

Downgrade drops proposal and compensation records. Applied graph changes and audit events remain.
"""

from alembic import op

revision = "0020_change_sets"
down_revision = "0019_m1_6_evidence"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
EDITOR = (
    f"{MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
    f"AND m.user_id = {UID} AND m.role IN ('editor', 'admin'))"
)


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE change_set (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            proposed_by uuid NOT NULL REFERENCES user_account(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            ontology_revision integer NOT NULL,
            revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
            source text NOT NULL CHECK (source ~ '^[a-z_]+$'),
            distribution distribution NOT NULL,
            title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
            items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
            labels jsonb NOT NULL CHECK (jsonb_typeof(labels) = 'object'),
            reviewed_by uuid REFERENCES user_account(id),
            application jsonb,
            reverts_id uuid,
            undone_by_id uuid,
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, reverts_id)
                REFERENCES change_set (workspace_id, id),
            FOREIGN KEY (workspace_id, undone_by_id)
                REFERENCES change_set (workspace_id, id),
            CHECK ((reviewed_by IS NULL) = (application IS NULL)),
            CHECK (reverts_id IS NULL OR application IS NOT NULL),
            CHECK (undone_by_id IS NULL OR application IS NOT NULL),
            UNIQUE (workspace_id, reverts_id)
        )
        """
    )
    op.execute(
        "CREATE INDEX change_set_recent ON change_set (workspace_id, created_at DESC, id DESC)"
    )
    op.execute("ALTER TABLE change_set ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE change_set FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY change_set_read ON change_set FOR SELECT TO octopus_app USING ({MEMBER})"
    )
    op.execute(
        "CREATE POLICY change_set_insert ON change_set FOR INSERT TO octopus_app "
        f"WITH CHECK ({EDITOR} AND proposed_by = {UID} "
        f"AND (reviewed_by IS NULL OR reviewed_by = {UID}))"
    )
    op.execute(
        "CREATE POLICY change_set_update ON change_set FOR UPDATE TO octopus_app "
        f"USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute(
        "CREATE POLICY change_set_owner ON change_set FOR ALL TO octopus_owner "
        f"USING (workspace_id = {WS}) WITH CHECK (workspace_id = {WS})"
    )
    op.execute("GRANT SELECT, INSERT ON change_set TO octopus_app")
    op.execute(
        "GRANT UPDATE (ontology_revision, revision, items, labels, distribution, reviewed_by, application, "
        "undone_by_id) ON change_set TO octopus_app"
    )


def downgrade() -> None:
    op.execute("DROP TABLE change_set")
