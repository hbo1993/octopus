"""Graph routes. Reads need membership; writes go through the command bus (editor+)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from octopus.modules.commands.bus import dispatch
from octopus.modules.graph import queries
from octopus.modules.graph.commands import (
    ArchiveNode,
    CreateNode,
    RestoreNode,
    UpdateNode,
    handle_archive_node,
    handle_create_node,
    handle_restore_node,
    handle_update_node,
)
from octopus.modules.graph.schemas import CreateNodeIn, NodeOut, NodePage, UpdateNodeIn
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member
from octopus.platform.http import parse_if_match
from octopus.platform.text import NoControl

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["graph"])

# NodeOut routes pass response_model_exclude_none=True so absent optional fields (a property's
# value for empty/none, deprecated_option) are omitted rather than null.


@router.get("/nodes")
async def list_nodes(
    ctx: Member,
    type: Annotated[str | None, Query(max_length=63), NoControl] = None,
    q: Annotated[str | None, Query(max_length=200), NoControl] = None,
    include_archived: Annotated[bool, Query()] = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    cursor: Annotated[str | None, Query(max_length=600), NoControl] = None,
) -> NodePage:
    return await queries.list_nodes(
        ctx, type_key=type, q=q, include_archived=include_archived, limit=limit, cursor=cursor
    )


@router.get("/nodes/{node_id}", response_model_exclude_none=True)
async def get_node(node_id: UUID, ctx: Member) -> NodeOut:
    return await queries.get_node(ctx, node_id)


@router.post(
    "/nodes", status_code=201, dependencies=[CsrfProtected], response_model_exclude_none=True
)
async def create_node(body: CreateNodeIn, ctx: Member) -> NodeOut:
    cmd = CreateNode(
        node_type_key=body.node_type_key,
        display_name=body.display_name,
        properties=body.properties,
    )
    out: NodeOut = (await dispatch(ctx, cmd, handle_create_node)).value
    return out


@router.patch("/nodes/{node_id}", dependencies=[CsrfProtected], response_model_exclude_none=True)
async def update_node(node_id: UUID, body: UpdateNodeIn, request: Request, ctx: Member) -> NodeOut:
    cmd = UpdateNode(
        node_id=node_id,
        expected_version=parse_if_match(request),
        display_name=body.display_name,
        properties=body.properties,
    )
    out: NodeOut = (await dispatch(ctx, cmd, handle_update_node)).value
    return out


@router.post(
    "/nodes/{node_id}/archive", dependencies=[CsrfProtected], response_model_exclude_none=True
)
async def archive_node(node_id: UUID, request: Request, ctx: Member) -> NodeOut:
    cmd = ArchiveNode(node_id=node_id, expected_version=parse_if_match(request))
    out: NodeOut = (await dispatch(ctx, cmd, handle_archive_node)).value
    return out


@router.post(
    "/nodes/{node_id}/restore", dependencies=[CsrfProtected], response_model_exclude_none=True
)
async def restore_node(node_id: UUID, request: Request, ctx: Member) -> NodeOut:
    cmd = RestoreNode(node_id=node_id, expected_version=parse_if_match(request))
    out: NodeOut = (await dispatch(ctx, cmd, handle_restore_node)).value
    return out
