"""Store MEDPICC notes for opportunity nodes."""

from alembic import op

revision = "0026_opportunity_details"
down_revision = "0025_opportunity_tags"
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
        CREATE TABLE opportunity_details (
            workspace_id uuid NOT NULL,
            opportunity_id uuid NOT NULL,
            notes jsonb NOT NULL,
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, opportunity_id),
            FOREIGN KEY (workspace_id, opportunity_id) REFERENCES node(workspace_id, id)
                ON DELETE CASCADE
        )
    """)
    op.execute("ALTER TABLE opportunity_details ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE opportunity_details FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY opportunity_details_read ON opportunity_details "
        f"FOR SELECT TO octopus_app USING ({MEMBER})"
    )
    op.execute(
        f"CREATE POLICY opportunity_details_insert ON opportunity_details "
        f"FOR INSERT TO octopus_app WITH CHECK ({EDITOR})"
    )
    op.execute(
        f"CREATE POLICY opportunity_details_update ON opportunity_details "
        f"FOR UPDATE TO octopus_app USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute(
        "GRANT SELECT, INSERT, UPDATE (notes, version) ON opportunity_details TO octopus_app"
    )


def downgrade() -> None:
    op.execute("DROP TABLE opportunity_details")
