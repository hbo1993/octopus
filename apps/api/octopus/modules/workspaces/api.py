"""Workspace and membership routes. Writes go through the command bus only."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.identity.deps import CsrfProtected, CurrentUser
from octopus.modules.workspaces import queries
from octopus.modules.workspaces.commands import (
    AddMember,
    ChangeMemberRole,
    CreateWorkspace,
    DeleteWorkspace,
    LinkSelfNode,
    RemoveMember,
    handle_add_member,
    handle_change_member_role,
    handle_create_workspace,
    handle_delete_workspace,
    handle_link_self_node,
    handle_remove_member,
)
from octopus.modules.workspaces.schemas import (
    AddMemberIn,
    AuditPage,
    ChangeRoleIn,
    CreateWorkspaceIn,
    DeleteWorkspaceIn,
    LinkSelfNodeIn,
    MemberOut,
    WorkspaceOut,
    WorkspaceSummary,
)
from octopus.platform.errors import ForbiddenAction
from octopus.platform.http import parse_if_match

router = APIRouter(prefix="/api/v1/workspaces", tags=["workspaces"])


async def member_context(
    workspace_id: UUID, request: Request, user: CurrentUser
) -> WorkspaceContext:
    role = await queries.resolve_role(workspace_id, user.id)  # NotFound for non-members
    return WorkspaceContext(
        workspace_id=workspace_id,
        user_id=user.id,
        role=role,
        request_id=request.state.request_id,
    )


Member = Annotated[WorkspaceContext, Depends(member_context)]


@router.get("")
async def list_workspaces(user: CurrentUser) -> list[WorkspaceSummary]:
    return await queries.list_workspaces(user.id)


@router.post("", status_code=201, dependencies=[CsrfProtected])
async def create_workspace(
    body: CreateWorkspaceIn, request: Request, user: CurrentUser
) -> WorkspaceOut:
    ctx = WorkspaceContext(
        workspace_id=None, user_id=user.id, role=None, request_id=request.state.request_id
    )
    cmd = CreateWorkspace(workspace_name=body.name, client_entries=body.client_entries)
    result = await dispatch(ctx, cmd, handle_create_workspace)
    out: WorkspaceOut = result.value
    return out


@router.get("/{workspace_id}")
async def get_workspace(ctx: Member) -> WorkspaceOut:
    return await queries.get_workspace(ctx)


@router.delete("/{workspace_id}", status_code=204, dependencies=[CsrfProtected])
async def delete_workspace(body: DeleteWorkspaceIn, request: Request, ctx: Member) -> Response:
    """Permanently delete the workspace for every member (``If-Match``: the workspace version).
    Only an administrator who created it may do this; the body repeats the workspace name."""
    cmd = DeleteWorkspace(expected_version=parse_if_match(request), confirm_name=body.confirm_name)
    await dispatch(ctx, cmd, handle_delete_workspace)
    return Response(status_code=204)


@router.put("/{workspace_id}/me/node", dependencies=[CsrfProtected])
async def link_self_node(body: LinkSelfNodeIn, ctx: Member) -> WorkspaceOut:
    await dispatch(ctx, LinkSelfNode(node_id=body.node_id), handle_link_self_node)
    return await queries.get_workspace(ctx)


@router.get("/{workspace_id}/members")
async def list_members(ctx: Member) -> list[MemberOut]:
    return await queries.list_members(ctx)


@router.post("/{workspace_id}/members", status_code=201, dependencies=[CsrfProtected])
async def add_member(body: AddMemberIn, ctx: Member) -> MemberOut:
    cmd = AddMember(email=body.email, role=body.role, reason=body.reason)
    result = await dispatch(ctx, cmd, handle_add_member)
    out: MemberOut = result.value
    return out


@router.patch("/{workspace_id}/members/{user_id}", dependencies=[CsrfProtected])
async def change_member_role(user_id: UUID, body: ChangeRoleIn, ctx: Member) -> MemberOut:
    result = await dispatch(
        ctx, ChangeMemberRole(user_id=user_id, role=body.role), handle_change_member_role
    )
    out: MemberOut = result.value
    return out


@router.delete("/{workspace_id}/members/{user_id}", status_code=204, dependencies=[CsrfProtected])
async def remove_member(user_id: UUID, ctx: Member) -> Response:
    await dispatch(ctx, RemoveMember(user_id=user_id), handle_remove_member)
    return Response(status_code=204)


@router.get("/{workspace_id}/audit")
async def list_audit(
    ctx: Member,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AuditPage:
    # Full audit log is admin-only (SEC08); membership is checked first (404 for non-members).
    if ctx.role != "admin":
        raise ForbiddenAction()
    return await queries.list_audit(ctx, cursor, limit)
