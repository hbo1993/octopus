"""Store the synthetic AI transcript under the current member's identity."""

from alembic import op

revision = "0030_ai_chat_history"
down_revision = "0029_opportunity_replay"
branch_labels = None
depends_on = None

_WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
_UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
_OWNER = f"workspace_id = {_WS} AND user_id = {_UID} AND octopus_is_member({_WS}, {_UID})"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE ai_chat_thread (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            user_id uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
            generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
            PRIMARY KEY (workspace_id, user_id)
        )
    """)
    op.execute("""
        CREATE TABLE ai_chat_turn (
            workspace_id uuid NOT NULL,
            user_id uuid NOT NULL,
            request_id uuid NOT NULL,
            ordinal bigint GENERATED ALWAYS AS IDENTITY,
            digest text NOT NULL,
            message text NOT NULL,
            result jsonb NOT NULL,
            selection_id uuid,
            PRIMARY KEY (workspace_id, user_id, request_id),
            FOREIGN KEY (workspace_id, user_id) REFERENCES ai_chat_thread(workspace_id, user_id)
                ON DELETE CASCADE
        )
    """)
    op.execute(
        "CREATE INDEX ai_chat_turn_recent_idx ON ai_chat_turn(workspace_id, user_id, ordinal DESC)"
    )
    for table, privileges in (
        ("ai_chat_thread", "SELECT, INSERT, UPDATE"),
        ("ai_chat_turn", "SELECT, INSERT, DELETE"),
    ):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY {table}_own ON {table} TO octopus_app USING ({_OWNER}) WITH CHECK ({_OWNER})"
        )
        op.execute(f"GRANT {privileges} ON {table} TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE ai_chat_turn")
    op.execute("DROP TABLE ai_chat_thread")
