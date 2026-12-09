"""M1.3 G01: defence in depth for ``octopus_delete_node``: the caller must be an editor or admin.

``CREATE OR REPLACE FUNCTION octopus_delete_node`` keeps the 0011 body (member of the active
workspace context, delete the incident relationships then the node, return the deleted
relationship IDs) and additionally requires the caller's ``membership.role`` to be ``editor`` or
``admin`` (the values of the 0001 CHECK; ``admin`` is the stored form of administrator). A viewer's
own app-role session calling the function directly is refused with ``insufficient_privilege``.
The ``graph.delete_node`` command still enforces the role first through ``dispatch()``; this check
only protects against a future caller that forgets to.

0011 is not edited because dev databases are already past it. ``CREATE OR REPLACE`` keeps the
owner, ``SECURITY DEFINER``, the ACL (EXECUTE for ``octopus_app`` only) and the pinned
``search_path``; they are restated anyway so the function's security properties are explicit
here. The downgrade restores the 0011 body verbatim.

Revision ID: 0013_m1_3_delete_role_check
Revises: 0012_m1_3_aliases
Create Date: 2026-12-10
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0013_m1_3_delete_role_check"
down_revision: str | None = "0012_m1_3_aliases"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
FUNCTION = "octopus_delete_node(uuid)"

_MEMBER_CHECK = """
          IF NOT public.octopus_is_member(ws, uid) THEN
            RAISE EXCEPTION 'not a member of the active workspace'
              USING ERRCODE = 'insufficient_privilege';
          END IF;"""

_ROLE_CHECK = """
          IF NOT EXISTS (
            SELECT 1 FROM public.membership m
             WHERE m.workspace_id = ws AND m.user_id = uid AND m.role IN ('editor', 'admin')
          ) THEN
            RAISE EXCEPTION 'editor role required'
              USING ERRCODE = 'insufficient_privilege';
          END IF;"""


def _function(checks: str) -> str:
    return f"""
        CREATE OR REPLACE FUNCTION octopus_delete_node(p_node uuid) RETURNS uuid[]
        LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
        DECLARE
          ws uuid := {WS};
          uid uuid := {UID};
          deleted uuid[];
        BEGIN{checks}
          WITH d AS (
            DELETE FROM public.relationship r
             WHERE r.workspace_id = ws AND (r.source_id = p_node OR r.target_id = p_node)
            RETURNING r.id
          )
          SELECT coalesce(array_agg(d.id ORDER BY d.id), '{{}}') INTO deleted FROM d;
          DELETE FROM public.node n WHERE n.workspace_id = ws AND n.id = p_node;
          RETURN deleted;
        END
        $$
        """


def _apply(checks: str) -> None:
    op.execute(_function(checks))
    op.execute(f"ALTER FUNCTION {FUNCTION} OWNER TO octopus_owner")
    op.execute(f"REVOKE ALL ON FUNCTION {FUNCTION} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FUNCTION} TO octopus_app")


def upgrade() -> None:
    _apply(_MEMBER_CHECK + _ROLE_CHECK)


def downgrade() -> None:
    _apply(_MEMBER_CHECK)
