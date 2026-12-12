"""Versioned MEDPICC tags scoped to an opportunity and its workspace."""

from alembic import op

revision = "0025_opportunity_tags"
down_revision = "0024_secondary_display_property"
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
        CREATE TABLE opportunity_tag (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            opportunity_id uuid NOT NULL,
            node_id uuid NOT NULL,
            tags text[] NOT NULL CHECK (cardinality(tags) <= 8 AND tags <@ ARRAY[
                'metrics', 'economic_buyer', 'decision_criteria', 'decision_process',
                'paper_process', 'identify_pain', 'champion', 'competition'
            ]),
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, opportunity_id, node_id),
            FOREIGN KEY (workspace_id, opportunity_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
            FOREIGN KEY (workspace_id, node_id) REFERENCES node(workspace_id, id) ON DELETE CASCADE,
            CHECK (opportunity_id <> node_id)
        )
    """)
    op.execute("CREATE INDEX opportunity_tag_node_idx ON opportunity_tag (workspace_id, node_id)")
    op.execute("ALTER TABLE opportunity_tag ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE opportunity_tag FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY opportunity_tag_read ON opportunity_tag FOR SELECT TO octopus_app USING ({MEMBER})"
    )
    op.execute(
        f"CREATE POLICY opportunity_tag_insert ON opportunity_tag FOR INSERT TO octopus_app WITH CHECK ({EDITOR})"
    )
    op.execute(
        f"CREATE POLICY opportunity_tag_update ON opportunity_tag FOR UPDATE TO octopus_app USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE (tags, version) ON opportunity_tag TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE opportunity_tag")
