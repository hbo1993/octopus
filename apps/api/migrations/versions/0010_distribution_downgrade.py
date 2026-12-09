"""M1.2 governance record for Internal Only definition-default downgrades (ADR-0002, SEC04).

* ``distribution_default_downgrade``: one append-only row per change of a node type, relationship
  type or property definition ``distribution_default`` from ``internal_only`` to ``standard``. It
  keeps the administrator's reason out of the audit log, exactly as ``membership_change`` does for
  membership: the audit event records the field keys ``distribution_default`` and ``reason`` only,
  never the reason text.
* ``octopus_app`` gets SELECT and INSERT only (no UPDATE or DELETE); RLS mirrors
  ``membership_change``: members of the active workspace read it, and only the acting member can
  insert a row naming themselves.

Purely additive: no existing row changes. The downgrade drops the table (the recorded reasons are
lost; definitions keep their current defaults).

Revision ID: 0010_distribution_downgrade
Revises: 0009_node_saved_as_draft
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0010_distribution_downgrade"
down_revision: str | None = "0009_node_saved_as_draft"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"
TABLE = "distribution_default_downgrade"


def upgrade() -> None:
    op.execute(
        f"""
        CREATE TABLE {TABLE} (
          workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id              uuid NOT NULL DEFAULT gen_random_uuid(),
          definition_kind text NOT NULL
                          CHECK (definition_kind IN ('node_type', 'relationship_type',
                                                     'property_def')),
          definition_id   uuid NOT NULL,
          reason          text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
          actor_id        uuid NOT NULL REFERENCES user_account(id),
          at              timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (workspace_id, id)
        )
        """
    )
    op.execute(f"ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {TABLE} FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {WS} AND {MEMBER}"
    ctx = f"workspace_id = {WS}"
    op.execute(
        f"CREATE POLICY {TABLE}_select_app ON {TABLE} FOR SELECT TO octopus_app USING ({member})"
    )
    op.execute(
        f"CREATE POLICY {TABLE}_insert_app ON {TABLE} FOR INSERT TO octopus_app "
        f"WITH CHECK ({member} AND actor_id = {UID})"
    )
    op.execute(
        f"CREATE POLICY {TABLE}_all_owner ON {TABLE} FOR ALL TO octopus_owner "
        f"USING ({ctx}) WITH CHECK ({ctx})"
    )
    op.execute(f"GRANT SELECT, INSERT ON {TABLE} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP TABLE {TABLE}")
