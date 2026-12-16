"""Command bus: the only write path for manual (and, later, AI) operations.

dispatch() opens one RLS-scoped transaction, locks the workspace row, resolves the caller's role
from `membership` inside it (never trusting the request), enforces the POLICY table, runs the
handler and appends the audit event in the same transaction.

The workspace row lock is taken *before* the role is read, in the mode the command's Policy.lock
names: FOR UPDATE (governance), FOR SHARE (graph writes) or FOR KEY SHARE (the rest). Every mode
conflicts with an in-flight governance transaction, so under READ COMMITTED the subsequent role
read sees the committed result of any concurrent removal or demotion (no stale-role window).
FOR SHARE additionally conflicts with the plain UPDATE of workspace.ontology_revision made by
every ontology command, so graph writes and ontology changes serialize per workspace (FOR KEY
SHARE would not: it does not conflict with a non-key UPDATE).

A deadlock (40P01) or serialization failure (40001), raised by a statement or at commit, becomes
409 version_conflict: the transaction is already rolled back, and the client refreshes and
retries as it does for a stale If-Match. The server never retries on its own.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, ClassVar, Literal, cast
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.policy import POLICY, Policy, Role, role_allows
from octopus.platform.audit import append_audit
from octopus.platform.config import get_settings
from octopus.platform.db import current_workspace_context, workspace_session
from octopus.platform.errors import (
    ForbiddenAction,
    NotFound,
    Unauthenticated,
    VersionConflict,
    is_concurrency_failure,
)


class WorkspaceContext(BaseModel):
    model_config = ConfigDict(frozen=True)

    workspace_id: UUID | None
    user_id: UUID
    role: Role | None = None
    request_id: str
    # Who initiated the command. Set only by server code (HTTP routes build manual contexts; the
    # AI runtime will build "ai" ones), never from request input. Manual-only actions check it
    # in the handler (ADR-0006).
    origin: Literal["manual", "ai"] = "manual"
    claim_origin: Literal["manual", "ai_extracted", "ai_inferred"] = "manual"


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: ClassVar[str]


@dataclass
class CommandResult:
    value: Any
    target_ids: list[UUID] = field(default_factory=lambda: list[UUID]())
    field_keys: list[str] = field(default_factory=lambda: list[str]())
    # False only for handlers that changed nothing (an idempotent no-op writes no audit event).
    audit: bool = True


type Handler[C: Command] = Callable[[AsyncSession, WorkspaceContext, C], Awaitable[CommandResult]]


_LOCK_SQL: dict[str, str] = {
    "update": "FOR UPDATE",
    "share": "FOR SHARE",
    "key_share": "FOR KEY SHARE",
}


async def _lock_workspace(session: AsyncSession, workspace_id: UUID, *, lock: str) -> None:
    mode = _LOCK_SQL[lock]
    locked = (
        await session.execute(
            text(f"SELECT id FROM workspace WHERE id = :ws {mode}"),  # noqa: S608 - fixed literal
            {"ws": workspace_id},
        )
    ).scalar_one_or_none()
    if locked is None:
        raise NotFound()


async def _resolve_role(session: AsyncSession, ctx: WorkspaceContext) -> Role | None:
    if ctx.workspace_id is None:
        return None
    row = (
        await session.execute(
            text("SELECT role FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
            {"ws": ctx.workspace_id, "uid": ctx.user_id},
        )
    ).scalar_one_or_none()
    return cast(Role | None, row)


async def _is_org_creator(session: AsyncSession, user_id: UUID) -> bool:
    email = (
        await session.execute(
            text("SELECT email FROM user_account WHERE id = :uid"), {"uid": user_id}
        )
    ).scalar_one_or_none()
    if email is None:
        raise Unauthenticated()
    return get_settings().can_create_workspaces(str(email))


async def dispatch[C: Command](ctx: WorkspaceContext, cmd: C, handler: Handler[C]) -> CommandResult:
    policy = POLICY.get(cmd.name)
    if policy is None:
        raise ForbiddenAction("Unknown command")
    try:
        return await _run(ctx, cmd, handler, policy)
    except DBAPIError as exc:
        if is_concurrency_failure(exc):
            raise VersionConflict() from exc
        raise


async def _run[C: Command](
    ctx: WorkspaceContext, cmd: C, handler: Handler[C], policy: Policy
) -> CommandResult:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        if policy.required_role == "org_creator":
            if not await _is_org_creator(session, ctx.user_id):
                raise ForbiddenAction("Workspace creation is not permitted for this user")
            role: Role | None = None
        else:
            if ctx.workspace_id is None:
                raise NotFound()
            await _lock_workspace(session, ctx.workspace_id, lock=policy.lock)
            role = await _resolve_role(session, ctx)
            if role is None:
                raise NotFound()  # non-members cannot distinguish existing from missing
            if not role_allows(role, policy.required_role):
                raise ForbiddenAction()

        return await _execute(session, ctx.model_copy(update={"role": role}), cmd, handler)


async def dispatch_reviewed[C: Command](
    session: AsyncSession, ctx: WorkspaceContext, cmd: C, handler: Handler[C], *, source: str
) -> CommandResult:
    """Run one approved command inside the Change Set's locked workspace transaction."""
    policy = POLICY.get(cmd.name)
    if (
        policy is None
        or policy.required_role == "org_creator"
        or policy.ai_exposure == "manual_only"
        or ctx.origin != "manual"
    ):
        raise ForbiddenAction()
    role = await _resolve_role(session, ctx)
    if role is None:
        raise NotFound()
    if not role_allows(role, policy.required_role):
        raise ForbiddenAction()
    return await _execute(
        session, ctx.model_copy(update={"role": role}), cmd, handler, source=source
    )


async def dispatch_nested[C: Command](
    session: AsyncSession, ctx: WorkspaceContext, cmd: C, handler: Handler[C]
) -> CommandResult:
    """Run a further command inside an outer command's transaction, with its own role check and
    audit event (e.g. client entries given when a workspace is created)."""
    policy = POLICY.get(cmd.name)
    if policy is None or policy.required_role == "org_creator" or ctx.origin != "manual":
        raise ForbiddenAction()
    if await current_workspace_context(session) != ctx.workspace_id:
        raise RuntimeError("nested command outside its workspace context")
    role = await _resolve_role(session, ctx)
    if role is None:
        raise NotFound()
    if not role_allows(role, policy.required_role):
        raise ForbiddenAction()
    return await _execute(session, ctx.model_copy(update={"role": role}), cmd, handler)


async def _execute[C: Command](
    session: AsyncSession,
    ctx: WorkspaceContext,
    cmd: C,
    handler: Handler[C],
    *,
    source: str | None = None,
) -> CommandResult:
    result = await handler(session, ctx, cmd)
    audit_ws = await current_workspace_context(session)
    if audit_ws is None:
        raise RuntimeError("command finished without a workspace context")
    if ctx.workspace_id is not None and audit_ws != ctx.workspace_id:
        raise RuntimeError("handler changed the workspace context")
    if result.audit:
        await append_audit(
            session,
            ctx.model_copy(update={"workspace_id": audit_ws}),
            cmd.name,
            result.target_ids,
            result.field_keys,
            actor_kind="ai_for_user" if ctx.origin == "ai" else "user",
            source=source or ctx.origin,
            approver_id=ctx.user_id if source is not None else None,
        )
    return result
