"""Client entries (ADR-0022): workspace-level information about the client.

- ``client_entry``: an ordered list per workspace. Title, text, claim type (``fact``,
  ``observation``, ``assumption`` or ``proposal``), author and dates. Not graph facts: no node,
  no relationship. Removing an entry archives it.
- ``client_entry_revision``: append-only, the title, text and claim type an entry had before each
  edit. The audit event of an edit records only IDs and field keys.

Revision ID: 0038_client_entries
Revises: 0037_notes
"""

from alembic import op

revision = "0038_client_entries"
down_revision = "0037_notes"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"workspace_id = {WS} AND octopus_is_member({WS}, {UID})"
EDITOR = (
    f"{MEMBER} AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = {WS} "
    f"AND m.user_id = {UID} AND m.role IN ('admin', 'editor'))"
)
CLAIM_TYPES = "('fact', 'observation', 'assumption', 'proposal')"


def upgrade() -> None:
    op.execute(f"""
        CREATE TABLE client_entry (
            workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            position integer NOT NULL CHECK (position >= 0),
            title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
            body text NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
            claim_type text NOT NULL CHECK (claim_type IN {CLAIM_TYPES}),
            lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active', 'archived')),
            created_by uuid NOT NULL REFERENCES user_account(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_by uuid NOT NULL REFERENCES user_account(id),
            updated_at timestamptz NOT NULL DEFAULT now(),
            version integer NOT NULL DEFAULT 1,
            PRIMARY KEY (workspace_id, id)
        )
    """)
    op.execute("CREATE INDEX client_entry_order_idx ON client_entry(workspace_id, position)")
    op.execute("""
        CREATE TABLE client_entry_revision (
            workspace_id uuid NOT NULL,
            id uuid NOT NULL DEFAULT gen_random_uuid(),
            entry_id uuid NOT NULL,
            title text NOT NULL,
            body text NOT NULL,
            claim_type text NOT NULL,
            entry_version integer NOT NULL,
            replaced_by uuid NOT NULL REFERENCES user_account(id),
            replaced_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (workspace_id, id),
            FOREIGN KEY (workspace_id, entry_id) REFERENCES client_entry(workspace_id, id)
                ON DELETE CASCADE
        )
    """)
    for table in ("client_entry", "client_entry_revision"):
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
        f"CREATE POLICY client_entry_update ON client_entry FOR UPDATE TO octopus_app "
        f"USING ({EDITOR}) WITH CHECK ({EDITOR})"
    )
    op.execute("GRANT SELECT, INSERT, UPDATE ON client_entry TO octopus_app")
    # Revisions are append-only: no UPDATE or DELETE grant.
    op.execute("GRANT SELECT, INSERT ON client_entry_revision TO octopus_app")


def downgrade() -> None:
    op.execute("DROP TABLE client_entry_revision")
    op.execute("DROP TABLE client_entry")
