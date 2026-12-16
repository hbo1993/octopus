"""One data mode (ADR-0023): every workspace is treated the same way.

Drops ``workspace.data_flag`` (synthetic or real) and its guard trigger. Nothing in the product
reads it any more: Octopus AI, workspace import and the demo loader work in every workspace.

Revision ID: 0039_one_data_mode
Revises: 0038_client_entries
"""

from alembic import op

revision = "0039_one_data_mode"
down_revision = "0038_client_entries"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS workspace_data_flag_guard ON workspace")
    op.execute("DROP FUNCTION IF EXISTS octopus_workspace_data_flag_guard()")
    op.execute("ALTER TABLE workspace DROP COLUMN data_flag")


def downgrade() -> None:
    # The original values are gone: every workspace comes back as synthetic.
    op.execute("ALTER TABLE workspace ADD COLUMN data_flag text NOT NULL DEFAULT 'synthetic'")
    op.execute(
        "ALTER TABLE workspace ADD CONSTRAINT workspace_data_flag_check "
        "CHECK (data_flag IN ('synthetic', 'real'))"
    )
    op.execute("ALTER TABLE workspace ALTER COLUMN data_flag DROP DEFAULT")
    op.execute(
        """
        CREATE FUNCTION octopus_workspace_data_flag_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          IF OLD.data_flag = 'real' AND NEW.data_flag <> 'real' THEN
            RAISE EXCEPTION 'data_flag cannot change from real to synthetic'
              USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END
        $$
        """
    )
    op.execute("REVOKE ALL ON FUNCTION octopus_workspace_data_flag_guard() FROM PUBLIC")
    op.execute(
        "CREATE TRIGGER workspace_data_flag_guard BEFORE UPDATE OF data_flag ON workspace "
        "FOR EACH ROW EXECUTE FUNCTION octopus_workspace_data_flag_guard()"
    )
