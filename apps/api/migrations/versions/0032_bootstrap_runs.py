"""Private workspace bootstrap runs: an imported file, its schema proposal and records."""

from alembic import op

revision = "0032_bootstrap_runs"
down_revision = "0031_login_recap"
branch_labels = None
depends_on = None

_WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
_UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
_OWNER = f"workspace_id = {_WS} AND user_id = {_UID} AND octopus_is_member({_WS}, {_UID})"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE bootstrap_run (
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            user_id uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
            request_id uuid NOT NULL,
            filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 255),
            file_format text NOT NULL,
            method text NOT NULL CHECK (method IN ('local', 'claude')),
            distribution text NOT NULL CHECK (distribution IN ('standard', 'internal_only')),
            phase text NOT NULL CHECK (
                phase IN ('scanning', 'schema_review', 'extracting', 'staging')
            ),
            document text NOT NULL CHECK (char_length(document) <= 1100000),
            sections integer NOT NULL CHECK (sections >= 0),
            cursor integer NOT NULL DEFAULT 0 CHECK (cursor >= 0),
            proposal jsonb NOT NULL,
            local_records jsonb NOT NULL,
            records jsonb NOT NULL,
            decisions jsonb NOT NULL DEFAULT '{}'::jsonb,
            staged jsonb NOT NULL DEFAULT '[]'::jsonb,
            version integer NOT NULL DEFAULT 1,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (id),
            UNIQUE (workspace_id, user_id, request_id)
        )
    """)
    op.execute(
        "CREATE INDEX bootstrap_run_recent_idx ON bootstrap_run(workspace_id, user_id, created_at DESC)"
    )
    op.execute("ALTER TABLE bootstrap_run ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE bootstrap_run FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY bootstrap_run_own ON bootstrap_run TO octopus_app "
        f"USING ({_OWNER}) WITH CHECK ({_OWNER})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON bootstrap_run TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE bootstrap_run")
