"""Delete a whole workspace: only an administrator who created it (product owner, 2026-12-20).

The app role already holds DELETE on ``workspace`` (0001), but no DELETE policy existed, so RLS
refused every delete. This adds one, for ``octopus_app`` only:

* ``ws_delete_app``: the row is the transaction's workspace (``app.workspace_id``), its
  ``created_by`` is the session user, and the session user is an ``admin`` member of it
  (``octopus_can_delete_workspace``). The command handler checks the same rule first; the
  database enforces it on its own as well.

Because that rule reads ``workspace.created_by`` and ``membership.role``, both are hardened so a
member cannot rewrite them with raw app-role SQL first (security review, 2026-12-20):

* ``workspace.created_by`` is immutable (trigger ``workspace_created_by_immutable``);
* ``membership`` INSERT/UPDATE/DELETE by ``octopus_app`` require the session user to be an admin
  of the workspace (``octopus_is_admin``), except the creator's own first admin row
  (``octopus_can_bootstrap_membership``, unchanged). Every app path that writes membership is
  already an admin-only command, so behaviour through the API is unchanged.

The helpers are ``STABLE SECURITY DEFINER`` with a pinned search_path, owned by octopus_owner, and
answers only for the current session user and workspace (so it is not a membership oracle).

Every tenant table reaches ``workspace`` through ON DELETE CASCADE (directly or via a parent),
so one DELETE removes the workspace's data. ``audit_event`` has no foreign key to ``workspace``
and is append-only: its per-workspace partition and rows are retained.

Revision ID: 0045_workspace_delete
Revises: 0044_task_add_dated
"""

from alembic import op

revision = "0045_workspace_delete"
down_revision = "0044_task_add_dated"
branch_labels = None
depends_on = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
FN = "octopus_can_delete_workspace(uuid, uuid)"
ADMIN_FN = "octopus_is_admin(uuid, uuid)"
MEMBER = f"octopus_is_member({WS}, {UID})"
ADMIN = f"octopus_is_admin({WS}, {UID})"
BOOTSTRAP = (
    f"(user_id = {UID} AND added_by = {UID} AND role = 'admin' "
    "AND octopus_can_bootstrap_membership(workspace_id, user_id))"
)


def _membership_policies(gate: str) -> None:
    for name in ("m_insert_app", "m_update_app", "m_delete_app"):
        op.execute(f"DROP POLICY IF EXISTS {name} ON membership")
    op.execute(
        "CREATE POLICY m_insert_app ON membership FOR INSERT TO octopus_app "
        f"WITH CHECK (workspace_id = {WS} AND ({gate} OR {BOOTSTRAP}))"
    )
    op.execute(
        "CREATE POLICY m_update_app ON membership FOR UPDATE TO octopus_app "
        f"USING (workspace_id = {WS} AND {gate}) WITH CHECK (workspace_id = {WS} AND {gate})"
    )
    op.execute(
        "CREATE POLICY m_delete_app ON membership FOR DELETE TO octopus_app "
        f"USING (workspace_id = {WS} AND {gate})"
    )


def upgrade() -> None:
    op.execute(
        f"""
        CREATE FUNCTION octopus_can_delete_workspace(ws uuid, uid uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT ws IS NOT NULL AND uid IS NOT NULL AND ws = {WS} AND uid = {UID}
             AND EXISTS (SELECT 1 FROM public.workspace w WHERE w.id = ws AND w.created_by = uid)
             AND EXISTS (SELECT 1 FROM public.membership m
                         WHERE m.workspace_id = ws AND m.user_id = uid AND m.role = 'admin')
        $$
        """
    )
    op.execute(
        f"""
        CREATE FUNCTION octopus_is_admin(ws uuid, uid uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT ws IS NOT NULL AND uid IS NOT NULL AND ws = {WS} AND uid = {UID}
             AND EXISTS (SELECT 1 FROM public.membership m
                         WHERE m.workspace_id = ws AND m.user_id = uid AND m.role = 'admin')
        $$
        """
    )
    for fn in (FN, ADMIN_FN):
        op.execute(f"ALTER FUNCTION {fn} OWNER TO octopus_owner")
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO octopus_app")
    _membership_policies(ADMIN)
    op.execute(
        """
        CREATE FUNCTION octopus_workspace_created_by_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
        BEGIN
          IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
            RAISE EXCEPTION 'workspace.created_by is immutable' USING ERRCODE = '42501';
          END IF;
          RETURN NEW;
        END
        $$
        """
    )
    op.execute("ALTER FUNCTION octopus_workspace_created_by_guard() OWNER TO octopus_owner")
    op.execute("REVOKE ALL ON FUNCTION octopus_workspace_created_by_guard() FROM PUBLIC")
    op.execute(
        "CREATE TRIGGER workspace_created_by_immutable BEFORE UPDATE OF created_by ON workspace "
        "FOR EACH ROW EXECUTE FUNCTION octopus_workspace_created_by_guard()"
    )
    op.execute(
        "CREATE POLICY ws_delete_app ON workspace FOR DELETE TO octopus_app "
        f"USING (id = {WS} AND created_by = {UID} AND octopus_can_delete_workspace(id, {UID}))"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS workspace_created_by_immutable ON workspace")
    op.execute("DROP FUNCTION IF EXISTS octopus_workspace_created_by_guard()")
    _membership_policies(MEMBER)
    op.execute("DROP POLICY IF EXISTS ws_delete_app ON workspace")
    op.execute(f"DROP FUNCTION IF EXISTS {FN}")
    op.execute(f"DROP FUNCTION IF EXISTS {ADMIN_FN}")
