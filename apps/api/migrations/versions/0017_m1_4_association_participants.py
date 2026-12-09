"""M1.4 association participant definitions (S07, plan M1.4 decision 10).

``association_participant_def``: the participant roles of an association node type (for example
an Assignment's ``assignee`` and ``project``), each bound to one relationship type whose source is
the association node. Same conventions as 0006: ``workspace_id`` first, PK ``(workspace_id, id)``,
composite FKs to ``node_type`` and ``relationship_type``, ENABLE + FORCE RLS, split ``*_app``
(membership) / ``*_all_owner`` (context-only) policies, and no DELETE for ``octopus_app``
(removing a role is a deferred M1.9 migration).

UNIQUE ``(ws, node_type_id, role_key)``, ``(ws, node_type_id, display_slot)`` (NULLs distinct) and
``(ws, node_type_id, relationship_type_id)``: a relationship type maps to exactly one role, so a
participant relationship's role is determined by its type. The "is an association", "not
symmetric", "source admits the type" and "at most 20" rules are enforced by the ontology
commands, which serialize on the workspace row (``ontology_revision``).

Purely additive: a new empty table. **Downgrade** drops the table (definitions are lost; node
types, relationship types and relationships are kept).

Revision ID: 0017_m1_4_associations (the file name is longer; alembic_version is varchar(32))
Revises: 0016_m1_4_context_delete_rules
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0017_m1_4_associations"
down_revision: str | None = "0016_m1_4_context_delete_rules"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"
TABLE = "association_participant_def"


def _create_policy(name: str, cmd: str, role: str, using: str | None, check: str | None) -> None:
    sql = f"CREATE POLICY {name} ON {TABLE} FOR {cmd} TO {role}"
    if using:
        sql += f" USING ({using})"
    if check:
        sql += f" WITH CHECK ({check})"
    op.execute(sql)


def upgrade() -> None:
    op.execute(
        f"""
        CREATE TABLE {TABLE} (
          workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
          id            uuid NOT NULL DEFAULT gen_random_uuid(),
          created_at    timestamptz NOT NULL DEFAULT now(),
          created_by    uuid NOT NULL REFERENCES user_account(id),
          updated_at    timestamptz NOT NULL DEFAULT now(),
          updated_by    uuid NOT NULL REFERENCES user_account(id),
          node_type_id  uuid NOT NULL,
          role_key      text NOT NULL CHECK (role_key ~ '^[a-z][a-z0-9_]{{0,62}}$'),
          label         text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
          relationship_type_id uuid NOT NULL,
          required      boolean NOT NULL DEFAULT true,
          display_slot  smallint CHECK (display_slot IN (1, 2)),
          version       integer NOT NULL DEFAULT 1,
          PRIMARY KEY (workspace_id, id),
          FOREIGN KEY (workspace_id, node_type_id) REFERENCES node_type (workspace_id, id),
          FOREIGN KEY (workspace_id, relationship_type_id)
            REFERENCES relationship_type (workspace_id, id),
          UNIQUE (workspace_id, node_type_id, role_key),
          UNIQUE (workspace_id, node_type_id, display_slot),
          UNIQUE (workspace_id, node_type_id, relationship_type_id)
        )
        """
    )
    op.execute(f"ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY")
    op.execute(f"ALTER TABLE {TABLE} FORCE ROW LEVEL SECURITY")
    member = f"workspace_id = {WS} AND {MEMBER}"
    ctx = f"workspace_id = {WS}"
    for cmd, using, check in (
        ("SELECT", member, None),
        ("INSERT", None, member),
        ("UPDATE", member, member),
    ):
        _create_policy(f"{TABLE}_{cmd.lower()}_app", cmd, "octopus_app", using, check)
    _create_policy(f"{TABLE}_all_owner", "ALL", "octopus_owner", ctx, ctx)
    op.execute(f"GRANT SELECT, INSERT, UPDATE ON {TABLE} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP TABLE {TABLE}")
