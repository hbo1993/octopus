"""M1.4 context node, relationship delete function, unique index replaced by the rule checker.

* ``relationship.context_node_id uuid`` (nullable): the node in whose context the relationship
  holds (for example the project a REPORTS_TO line applies to). Composite FK
  ``(workspace_id, context_node_id) -> node (workspace_id, id)`` with no ``ON DELETE`` action, so
  a context node can never vanish under a relationship (``graph.delete_node`` refuses first with
  ``node_used_as_context``). Partial index ``relationship_context_idx`` for that lookup.
* ``octopus_delete_relationship(p_rel uuid) RETURNS boolean``: ``SECURITY DEFINER`` in the 0013
  style (pinned ``search_path``, member of the active workspace context plus ``editor``/``admin``
  role, workspace filter, ``REVOKE`` from ``PUBLIC``, ``EXECUTE`` for ``octopus_app`` only). It
  deletes one relationship of the active workspace and returns whether a row was deleted; a
  foreign or missing ID returns false. ``octopus_app`` still has no DELETE grant. The
  ``graph.delete_relationship`` command is the only caller.
* ``DROP INDEX relationship_active_unique_idx`` (0007): S08 and Appendix A need several active
  same-pair rows (other periods, other contexts). Duplicates and cardinality are enforced by the
  shared rule checker under sorted advisory locks (``graph/rules.py``) for every write path.

Additive with safe defaults: existing rows get ``context_node_id = NULL`` (no UPDATE). The
existing RLS policies on ``relationship`` cover the new column.

**Downgrade** drops the function, the index, the FK and the column (contexts are lost; rows are
kept) and recreates the unique index, which fails loudly (and rolls the downgrade back) when two
active rows share a type and pair.

Revision ID: 0016_m1_4_context_delete_rules
Revises: 0015_m1_4_validity
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0016_m1_4_context_delete_rules"
down_revision: str | None = "0015_m1_4_validity"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
FUNCTION = "octopus_delete_relationship(uuid)"

_FUNCTION_SQL = f"""
    CREATE FUNCTION octopus_delete_relationship(p_rel uuid) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      ws uuid := {WS};
      uid uuid := {UID};
      n integer;
    BEGIN
      IF NOT public.octopus_is_member(ws, uid) THEN
        RAISE EXCEPTION 'not a member of the active workspace'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.membership m
         WHERE m.workspace_id = ws AND m.user_id = uid AND m.role IN ('editor', 'admin')
      ) THEN
        RAISE EXCEPTION 'editor role required'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      DELETE FROM public.relationship r WHERE r.workspace_id = ws AND r.id = p_rel;
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN n > 0;
    END
    $$
    """


def upgrade() -> None:
    op.execute("ALTER TABLE relationship ADD COLUMN context_node_id uuid")
    op.execute(
        "ALTER TABLE relationship ADD CONSTRAINT relationship_context_node_fk "
        "FOREIGN KEY (workspace_id, context_node_id) REFERENCES node (workspace_id, id)"
    )
    op.execute(
        "CREATE INDEX relationship_context_idx ON relationship (workspace_id, context_node_id) "
        "WHERE context_node_id IS NOT NULL"
    )
    op.execute("DROP INDEX relationship_active_unique_idx")
    op.execute(_FUNCTION_SQL)
    op.execute(f"ALTER FUNCTION {FUNCTION} OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {FUNCTION} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FUNCTION} TO octopus_app")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION {FUNCTION}")
    op.execute(
        "CREATE UNIQUE INDEX relationship_active_unique_idx ON relationship "
        "(workspace_id, relationship_type_id, source_id, target_id) WHERE lifecycle = 'active'"
    )
    op.execute("DROP INDEX relationship_context_idx")
    op.execute("ALTER TABLE relationship DROP CONSTRAINT relationship_context_node_fk")
    op.execute("ALTER TABLE relationship DROP COLUMN context_node_id")
