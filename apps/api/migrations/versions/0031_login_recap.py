"""Keep the previous successful sign-in with the session that follows it."""

from alembic import op

revision = "0031_login_recap"
down_revision = "0030_ai_chat_history"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE user_account ADD COLUMN last_login_at timestamptz")
    op.execute("ALTER TABLE session ADD COLUMN previous_login_at timestamptz")


def downgrade() -> None:
    op.execute("ALTER TABLE session DROP COLUMN previous_login_at")
    op.execute("ALTER TABLE user_account DROP COLUMN last_login_at")
