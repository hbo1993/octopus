"""Workspace and membership commands. Each handler runs inside dispatch()'s transaction."""

from __future__ import annotations

from typing import ClassVar, cast
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.workspaces.models import (
    NOTIFICATION_MEMBER_ADDED,
    MembershipChangeKind,
    Role,
)
from octopus.modules.workspaces.queries import fetch_member
from octopus.modules.workspaces.schemas import Email, Reason, WorkspaceName, WorkspaceOut
from octopus.platform.db import set_workspace_context
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed


class CreateWorkspace(Command):
    name: ClassVar[str] = "workspace.create"
    workspace_name: WorkspaceName
    data_flag: str = "synthetic"


class AddMember(Command):
    name: ClassVar[str] = "membership.add"
    email: Email
    role: Role
    reason: Reason


class ChangeMemberRole(Command):
    name: ClassVar[str] = "membership.change_role"
    user_id: UUID
    role: Role


class RemoveMember(Command):
    name: ClassVar[str] = "membership.remove"
    user_id: UUID


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


async def handle_create_workspace(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateWorkspace
) -> CommandResult:
    if cmd.data_flag != "synthetic":
        raise ValidationFailed("Only synthetic workspaces can be created in this release")
    workspace_id = uuid4()
    await set_workspace_context(session, workspace_id)
    await session.execute(
        text(
            "INSERT INTO workspace (id, name, data_flag, created_by) "
            "VALUES (:id, :name, :flag, :by)"
        ),
        {"id": workspace_id, "name": cmd.workspace_name, "flag": cmd.data_flag, "by": ctx.user_id},
    )
    await session.execute(text("SELECT octopus_create_audit_partition(:ws)"), {"ws": workspace_id})
    await session.execute(
        text(
            "INSERT INTO membership (workspace_id, user_id, role, added_by) "
            "VALUES (:ws, :uid, 'admin', :uid)"
        ),
        {"ws": workspace_id, "uid": ctx.user_id},
    )
    out = WorkspaceOut(
        id=workspace_id, name=cmd.workspace_name, data_flag="synthetic", role="admin", version=1
    )
    return CommandResult(value=out, target_ids=[workspace_id], field_keys=["name", "data_flag"])


async def _lock_workspace(session: AsyncSession, workspace_id: UUID) -> None:
    """Serialize membership governance per workspace (last-admin rule under concurrency)."""
    locked = (
        await session.execute(
            text("SELECT id FROM workspace WHERE id = :ws FOR UPDATE"), {"ws": workspace_id}
        )
    ).scalar_one_or_none()
    if locked is None:
        raise NotFound()


async def _admin_ids(session: AsyncSession, workspace_id: UUID) -> list[UUID]:
    rows = await session.execute(
        text("SELECT user_id FROM membership WHERE workspace_id = :ws AND role = 'admin'"),
        {"ws": workspace_id},
    )
    return [UUID(str(r)) for r in rows.scalars()]


async def _current_role(session: AsyncSession, workspace_id: UUID, user_id: UUID) -> Role:
    role = (
        await session.execute(
            text("SELECT role FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
            {"ws": workspace_id, "uid": user_id},
        )
    ).scalar_one_or_none()
    if role is None:
        raise NotFound()
    return cast(Role, role)


async def _record_change(
    session: AsyncSession,
    ctx: WorkspaceContext,
    user_id: UUID,
    kind: MembershipChangeKind,
    reason: str | None = None,
) -> None:
    await session.execute(
        text(
            "INSERT INTO membership_change (workspace_id, user_id, kind, reason, actor_id) "
            "VALUES (:ws, :uid, :kind, :reason, :actor)"
        ),
        {"ws": _ws(ctx), "uid": user_id, "kind": kind, "reason": reason, "actor": ctx.user_id},
    )


async def handle_add_member(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddMember
) -> CommandResult:
    ws = _ws(ctx)
    await _lock_workspace(session, ws)
    users = (
        (
            await session.execute(
                text("SELECT id FROM user_account WHERE lower(email) = :email LIMIT 2"),
                {"email": cmd.email},
            )
        )
        .scalars()
        .all()
    )
    if len(users) != 1:
        raise ValidationFailed("No single user with this email has signed in yet")
    user_id = UUID(str(users[0]))
    exists = (
        await session.execute(
            text("SELECT 1 FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
            {"ws": ws, "uid": user_id},
        )
    ).scalar_one_or_none()
    if exists is not None:
        raise ValidationFailed("User is already a member of this workspace")

    admins = await _admin_ids(session, ws)
    await session.execute(
        text(
            "INSERT INTO membership (workspace_id, user_id, role, added_by) "
            "VALUES (:ws, :uid, :role, :by)"
        ),
        {"ws": ws, "uid": user_id, "role": cmd.role, "by": ctx.user_id},
    )
    await _record_change(session, ctx, user_id, "add", cmd.reason)
    for admin_id in admins:
        await session.execute(
            text(
                "INSERT INTO notification (workspace_id, recipient_id, kind, subject_id) "
                "VALUES (:ws, :rid, :kind, :sid)"
            ),
            {"ws": ws, "rid": admin_id, "kind": NOTIFICATION_MEMBER_ADDED, "sid": user_id},
        )
    member = await fetch_member(session, ws, user_id)
    return CommandResult(value=member, target_ids=[user_id], field_keys=["role", "reason"])


async def handle_change_member_role(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ChangeMemberRole
) -> CommandResult:
    ws = _ws(ctx)
    await _lock_workspace(session, ws)
    current = await _current_role(session, ws, cmd.user_id)
    if current == "admin" and cmd.role != "admin" and len(await _admin_ids(session, ws)) <= 1:
        raise ForbiddenAction("The last administrator cannot be demoted")
    if current != cmd.role:
        await session.execute(
            text(
                "UPDATE membership SET role = :role, version = version + 1 "
                "WHERE workspace_id = :ws AND user_id = :uid"
            ),
            {"ws": ws, "uid": cmd.user_id, "role": cmd.role},
        )
        await _record_change(session, ctx, cmd.user_id, "change_role")
    member = await fetch_member(session, ws, cmd.user_id)
    return CommandResult(value=member, target_ids=[cmd.user_id], field_keys=["role"])


async def handle_remove_member(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RemoveMember
) -> CommandResult:
    ws = _ws(ctx)
    await _lock_workspace(session, ws)
    current = await _current_role(session, ws, cmd.user_id)
    if current == "admin" and len(await _admin_ids(session, ws)) <= 1:
        raise ForbiddenAction("The last administrator cannot be removed")
    # Record first: RLS only lets current members write governance records (an administrator
    # removing themselves is no longer a member after the DELETE).
    await _record_change(session, ctx, cmd.user_id, "remove")
    await session.execute(
        text("DELETE FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
        {"ws": ws, "uid": cmd.user_id},
    )
    return CommandResult(value=None, target_ids=[cmd.user_id], field_keys=[])
