"""Workspace and membership commands. Each handler runs inside dispatch()'s transaction."""

from __future__ import annotations

from typing import ClassVar, cast
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.client.service import (
    MAX_CREATION_ENTRIES,
    AddClientEntry,
    ClientEntryIn,
    handle_add_client_entry,
)
from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext, dispatch_nested
from octopus.modules.graph.groups import (
    DEFAULT_CATEGORY,
    GroupDefinitionIn,
    insert_category,
    insert_group,
)
from octopus.modules.ontology.commands import CreateNodeType, handle_create_node_type
from octopus.modules.workspaces.models import (
    NOTIFICATION_MEMBER_ADDED,
    MembershipChangeKind,
    Role,
)
from octopus.modules.workspaces.queries import fetch_member
from octopus.modules.workspaces.schemas import Email, Reason, WorkspaceName, WorkspaceOut
from octopus.platform.config import get_settings
from octopus.platform.db import set_workspace_context
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed


class CreateWorkspace(Command):
    name: ClassVar[str] = "workspace.create"
    workspace_name: WorkspaceName
    client_entries: list[ClientEntryIn] = Field(
        default_factory=list, max_length=MAX_CREATION_ENTRIES
    )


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


class LinkSelfNode(Command):
    """Pick (or clear) the node that represents the caller. Only ever the caller's own link."""

    name: ClassVar[str] = "membership.link_self_node"
    node_id: UUID | None


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


async def handle_create_workspace(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateWorkspace
) -> CommandResult:
    workspace_id = uuid4()
    await set_workspace_context(session, workspace_id)
    await session.execute(
        text("INSERT INTO workspace (id, name, created_by) VALUES (:id, :name, :by)"),
        {"id": workspace_id, "name": cmd.workspace_name, "by": ctx.user_id},
    )
    await session.execute(text("SELECT octopus_create_audit_partition(:ws)"), {"ws": workspace_id})
    await session.execute(
        text(
            "INSERT INTO membership (workspace_id, user_id, role, added_by) "
            "VALUES (:ws, :uid, 'admin', :uid)"
        ),
        {"ws": workspace_id, "uid": ctx.user_id},
    )
    team_group = get_settings().team_group_name
    # The default "Company" category holds the team group; the type of the members' own nodes
    # is added to it when that node is first created (import) or by an administrator.
    company = await insert_category(session, workspace_id, DEFAULT_CATEGORY, [])
    await insert_group(session, workspace_id, GroupDefinitionIn(name=team_group), company)
    entry_ctx = ctx.model_copy(update={"workspace_id": workspace_id})
    # Event and Milestone are built in: one type each, through the ordinary command.
    for built_in in (
        CreateNodeType(key="event", label="Event", icon="calendar", is_event=True),
        CreateNodeType(key="milestone", label="Milestone", icon="flag", is_milestone=True),
    ):
        await dispatch_nested(session, entry_ctx, built_in, handle_create_node_type)
    # Client entries given at creation: the same command as later edits, each with its own audit.
    for entry in cmd.client_entries:
        await dispatch_nested(
            session, entry_ctx, AddClientEntry(body=entry), handle_add_client_entry
        )
    out = WorkspaceOut(
        id=workspace_id,
        name=cmd.workspace_name,
        role="admin",
        version=1,
        team_group=team_group,
    )
    return CommandResult(value=out, target_ids=[workspace_id], field_keys=["name"])


async def _lock_workspace(session: AsyncSession, workspace_id: UUID) -> None:
    """Serialize membership governance per workspace (last-admin rule under concurrency)."""
    locked = (
        await session.execute(
            text("SELECT id FROM workspace WHERE id = :ws FOR UPDATE"), {"ws": workspace_id}
        )
    ).scalar_one_or_none()
    if locked is None:
        raise NotFound()


async def admin_ids(session: AsyncSession, workspace_id: UUID) -> list[UUID]:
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

    admins = await admin_ids(session, ws)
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
    if current == "admin" and cmd.role != "admin" and len(await admin_ids(session, ws)) <= 1:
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
    if current == "admin" and len(await admin_ids(session, ws)) <= 1:
        raise ForbiddenAction("The last administrator cannot be removed")
    # Record first: RLS only lets current members write governance records (an administrator
    # removing themselves is no longer a member after the DELETE).
    await _record_change(session, ctx, cmd.user_id, "remove")
    await session.execute(
        text("DELETE FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
        {"ws": ws, "uid": cmd.user_id},
    )
    return CommandResult(value=None, target_ids=[cmd.user_id], field_keys=[])


async def handle_link_self_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: LinkSelfNode
) -> CommandResult:
    ws = _ws(ctx)
    if cmd.node_id is None:
        await session.execute(
            text("DELETE FROM member_node WHERE workspace_id = :ws AND user_id = :uid"),
            {"ws": ws, "uid": ctx.user_id},
        )
        return CommandResult(value=None, target_ids=[ctx.user_id], field_keys=["self_node"])
    node = (
        (
            await session.execute(
                text(
                    "SELECT n.lifecycle, nt.is_association, nt.is_event, nt.has_power_interest, "
                    "EXISTS (SELECT 1 FROM node_type p WHERE p.workspace_id = n.workspace_id "
                    "AND p.has_power_interest AND p.archived_at IS NULL) AS has_people_types "
                    "FROM node n "
                    "JOIN node_type nt ON nt.workspace_id = n.workspace_id "
                    "AND nt.id = n.node_type_id "
                    "WHERE n.workspace_id = :ws AND n.id = :id FOR SHARE OF n"
                ),
                {"ws": ws, "id": cmd.node_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if node is None:
        raise NotFound()
    # People types are the ones with power / interest; when a workspace has any, only those can
    # represent a member, so no one can claim an organization or project and block it.
    not_person = node["has_people_types"] and not node["has_power_interest"]
    if node["lifecycle"] != "active" or node["is_association"] or node["is_event"] or not_person:
        raise ValidationFailed(
            "Choose an active person to represent you.", code="invalid_self_node"
        )
    taken = (
        await session.execute(
            text(
                "SELECT user_id FROM member_node WHERE workspace_id = :ws AND node_id = :id "
                "AND user_id <> :uid"
            ),
            {"ws": ws, "id": cmd.node_id, "uid": ctx.user_id},
        )
    ).first()
    if taken is not None:
        raise ValidationFailed("Another member already chose this node.", code="self_node_taken")
    await session.execute(
        text(
            "INSERT INTO member_node (workspace_id, user_id, node_id) VALUES (:ws, :uid, :id) "
            "ON CONFLICT (workspace_id, user_id) DO UPDATE SET node_id = EXCLUDED.node_id, "
            "linked_at = now()"
        ),
        {"ws": ws, "uid": ctx.user_id, "id": cmd.node_id},
    )
    return CommandResult(
        value=None, target_ids=[ctx.user_id, cmd.node_id], field_keys=["self_node"]
    )
