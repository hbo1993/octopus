"""RLS requires workspace membership, not only a matching app.workspace_id (security review M2).

Policies are split by role:

* ``*_app`` (TO octopus_app): every tenant policy additionally requires
  ``octopus_is_member(app.workspace_id, app.user_id)``, so a forged or buggy workspace context for
  a non-member sees no rows and cannot write. Narrow exceptions, each a separate predicate:
  - workspace INSERT: only a row whose ``created_by`` is the session user (workspace creation);
  - membership INSERT: the creator's own first ``admin`` row in a workspace with no members yet
    (``octopus_can_bootstrap_membership``);
  - audit_event INSERT: the actor who removed *themselves* earlier in the same transaction
    (``octopus_self_removed_in_tx``), so self-removal stays auditable.
* ``*_owner`` (TO octopus_owner): unchanged 0001 semantics (context-only, still FORCEd and fail
  closed). The owner is NOLOGIN and is reached only by migrations, fixtures and the SECURITY
  DEFINER helpers below. Because those helpers run as the owner, the owner policies never call
  them, which rules out policy recursion.

Helpers are ``STABLE SECURITY DEFINER`` with a pinned search_path, owned by octopus_owner, and only
answer for the current session user (``uid = app.user_id``) so they cannot be used as a membership
oracle for other users.

Revision ID: 0002_rls_membership
Revises: 0001_cp1_workspaces
Create Date: 2026-12-08
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0002_rls_membership"
down_revision: str | None = "0001_cp1_workspaces"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

WS = "NULLIF(current_setting('app.workspace_id', true), '')::uuid"
UID = "NULLIF(current_setting('app.user_id', true), '')::uuid"
MEMBER = f"octopus_is_member({WS}, {UID})"

FUNCTIONS = (
    "octopus_is_member(uuid, uuid)",
    "octopus_can_bootstrap_membership(uuid, uuid)",
    "octopus_self_removed_in_tx(uuid, uuid)",
)

# (table, policy name, command, USING, WITH CHECK) — 0001 semantics, now owner-only.
OWNER_POLICIES: tuple[tuple[str, str, str, str | None, str | None], ...] = (
    (
        "workspace",
        "ws_select",
        "SELECT",
        f"id = {WS} OR id IN (SELECT m.workspace_id FROM membership m WHERE m.user_id = {UID})",
        None,
    ),
    ("workspace", "ws_insert", "INSERT", None, f"id = {WS}"),
    ("workspace", "ws_update", "UPDATE", f"id = {WS}", f"id = {WS}"),
    ("membership", "m_select", "SELECT", f"user_id = {UID} OR workspace_id = {WS}", None),
    ("membership", "m_insert", "INSERT", None, f"workspace_id = {WS}"),
    ("membership", "m_update", "UPDATE", f"workspace_id = {WS}", f"workspace_id = {WS}"),
    ("membership", "m_delete", "DELETE", f"workspace_id = {WS}", None),
    ("membership_change", "mc_select", "SELECT", f"workspace_id = {WS}", None),
    ("membership_change", "mc_insert", "INSERT", None, f"workspace_id = {WS}"),
    (
        "notification",
        "n_select",
        "SELECT",
        f"workspace_id = {WS} AND recipient_id = {UID}",
        None,
    ),
    ("notification", "n_insert", "INSERT", None, f"workspace_id = {WS}"),
    (
        "notification",
        "n_update",
        "UPDATE",
        f"workspace_id = {WS} AND recipient_id = {UID}",
        f"workspace_id = {WS} AND recipient_id = {UID}",
    ),
    ("audit_event", "a_select", "SELECT", f"workspace_id = {WS}", None),
    ("audit_event", "a_insert", "INSERT", None, f"workspace_id = {WS}"),
)

_WS_MEMBER = f"workspace_id = {WS} AND {MEMBER}"

APP_POLICIES: tuple[tuple[str, str, str, str | None, str | None], ...] = (
    (
        "workspace",
        "ws_select",
        "SELECT",
        f"octopus_is_member(id, {UID}) AND ({WS} IS NULL OR id = {WS})",
        None,
    ),
    ("workspace", "ws_insert", "INSERT", None, f"id = {WS} AND created_by = {UID}"),
    ("workspace", "ws_update", "UPDATE", f"id = {WS} AND {MEMBER}", f"id = {WS} AND {MEMBER}"),
    (
        "membership",
        "m_select",
        "SELECT",
        f"(user_id = {UID} AND ({WS} IS NULL OR workspace_id = {WS})) OR ({_WS_MEMBER})",
        None,
    ),
    (
        "membership",
        "m_insert",
        "INSERT",
        None,
        f"workspace_id = {WS} AND ({MEMBER} OR (user_id = {UID} AND added_by = {UID} "
        f"AND role = 'admin' AND octopus_can_bootstrap_membership(workspace_id, user_id)))",
    ),
    ("membership", "m_update", "UPDATE", _WS_MEMBER, _WS_MEMBER),
    ("membership", "m_delete", "DELETE", _WS_MEMBER, None),
    ("membership_change", "mc_select", "SELECT", _WS_MEMBER, None),
    ("membership_change", "mc_insert", "INSERT", None, f"{_WS_MEMBER} AND actor_id = {UID}"),
    ("notification", "n_select", "SELECT", f"{_WS_MEMBER} AND recipient_id = {UID}", None),
    ("notification", "n_insert", "INSERT", None, _WS_MEMBER),
    (
        "notification",
        "n_update",
        "UPDATE",
        f"{_WS_MEMBER} AND recipient_id = {UID}",
        f"{_WS_MEMBER} AND recipient_id = {UID}",
    ),
    ("audit_event", "a_select", "SELECT", _WS_MEMBER, None),
    (
        "audit_event",
        "a_insert",
        "INSERT",
        None,
        f"workspace_id = {WS} AND actor_id = {UID} "
        f"AND ({MEMBER} OR octopus_self_removed_in_tx({WS}, {UID}))",
    ),
)


def _create_policy(
    table: str, name: str, cmd: str, using: str | None, check: str | None, role: str | None
) -> None:
    sql = f"CREATE POLICY {name} ON {table} FOR {cmd}"
    if role:
        sql += f" TO {role}"
    if using:
        sql += f" USING ({using})"
    if check:
        sql += f" WITH CHECK ({check})"
    op.execute(sql)


def upgrade() -> None:
    op.execute(
        f"""
        CREATE FUNCTION octopus_is_member(ws uuid, uid uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT ws IS NOT NULL AND uid IS NOT NULL AND uid = {UID}
             AND EXISTS (SELECT 1 FROM public.membership m
                         WHERE m.workspace_id = ws AND m.user_id = uid)
        $$
        """
    )
    op.execute(
        f"""
        CREATE FUNCTION octopus_can_bootstrap_membership(ws uuid, uid uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT ws IS NOT NULL AND uid IS NOT NULL AND ws = {WS} AND uid = {UID}
             AND EXISTS (SELECT 1 FROM public.workspace w WHERE w.id = ws AND w.created_by = uid)
             AND NOT EXISTS (SELECT 1 FROM public.membership m WHERE m.workspace_id = ws)
        $$
        """
    )
    # True only if `uid` removed their own membership of `ws` in the current (top-level)
    # transaction and is no longer a member. Lets dispatch() audit a self-removal.
    op.execute(
        f"""
        CREATE FUNCTION octopus_self_removed_in_tx(ws uuid, uid uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
          SELECT ws IS NOT NULL AND uid IS NOT NULL AND ws = {WS} AND uid = {UID}
             AND EXISTS (SELECT 1 FROM public.membership_change c
                         WHERE c.workspace_id = ws AND c.user_id = uid AND c.actor_id = uid
                           AND c.kind = 'remove' AND c.xmin = pg_current_xact_id()::xid)
             AND NOT EXISTS (SELECT 1 FROM public.membership m
                             WHERE m.workspace_id = ws AND m.user_id = uid)
        $$
        """
    )
    for fn in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {fn} OWNER TO octopus_owner")
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO octopus_app")

    for table, name, _cmd, _using, _check in OWNER_POLICIES:
        op.execute(f"DROP POLICY {name} ON {table}")
    for table, name, cmd, using, check in OWNER_POLICIES:
        _create_policy(table, f"{name}_owner", cmd, using, check, "octopus_owner")
    for table, name, cmd, using, check in APP_POLICIES:
        _create_policy(table, f"{name}_app", cmd, using, check, "octopus_app")


def downgrade() -> None:
    for table, name, _cmd, _using, _check in APP_POLICIES:
        op.execute(f"DROP POLICY {name}_app ON {table}")
    for table, name, _cmd, _using, _check in OWNER_POLICIES:
        op.execute(f"DROP POLICY {name}_owner ON {table}")
    for table, name, cmd, using, check in OWNER_POLICIES:
        _create_policy(table, name, cmd, using, check, None)
    for fn in FUNCTIONS:
        op.execute(f"DROP FUNCTION {fn}")
