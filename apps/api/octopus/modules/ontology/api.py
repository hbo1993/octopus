"""Ontology routes. Reads need membership; writes go through the command bus (admin only)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.ontology import queries
from octopus.modules.ontology.commands import (
    AddPropertyDef,
    ArchiveNodeType,
    CreateNodeType,
    RestoreNodeType,
    UpdateNodeType,
    UpdatePropertyDef,
    handle_add_property_def,
    handle_archive_node_type,
    handle_create_node_type,
    handle_restore_node_type,
    handle_update_node_type,
    handle_update_property_def,
)
from octopus.modules.ontology.schemas import (
    AddPropertyDefIn,
    CreateNodeTypeIn,
    NodeTypeOut,
    PropertyDefOut,
    UpdateNodeTypeIn,
    UpdatePropertyDefIn,
)
from octopus.modules.workspaces.api import Member
from octopus.platform.http import parse_if_match

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["ontology"])


@router.get("/node-types")
async def list_node_types(
    ctx: Member, include_archived: Annotated[bool, Query()] = False
) -> list[NodeTypeOut]:
    return await queries.list_node_types(ctx, include_archived)


@router.post("/node-types", status_code=201, dependencies=[CsrfProtected])
async def create_node_type(body: CreateNodeTypeIn, ctx: Member) -> NodeTypeOut:
    cmd = CreateNodeType(**body.model_dump())
    out: NodeTypeOut = (await dispatch(ctx, cmd, handle_create_node_type)).value
    return out


@router.patch("/node-types/{node_type_id}", dependencies=[CsrfProtected])
async def update_node_type(
    node_type_id: UUID, body: UpdateNodeTypeIn, request: Request, ctx: Member
) -> NodeTypeOut:
    cmd = UpdateNodeType(
        node_type_id=node_type_id,
        expected_version=parse_if_match(request),
        **body.model_dump(exclude_unset=True),
    )
    out: NodeTypeOut = (await dispatch(ctx, cmd, handle_update_node_type)).value
    return out


@router.post("/node-types/{node_type_id}/archive", dependencies=[CsrfProtected])
async def archive_node_type(node_type_id: UUID, request: Request, ctx: Member) -> NodeTypeOut:
    cmd = ArchiveNodeType(node_type_id=node_type_id, expected_version=parse_if_match(request))
    out: NodeTypeOut = (await dispatch(ctx, cmd, handle_archive_node_type)).value
    return out


@router.post("/node-types/{node_type_id}/restore", dependencies=[CsrfProtected])
async def restore_node_type(node_type_id: UUID, request: Request, ctx: Member) -> NodeTypeOut:
    cmd = RestoreNodeType(node_type_id=node_type_id, expected_version=parse_if_match(request))
    out: NodeTypeOut = (await dispatch(ctx, cmd, handle_restore_node_type)).value
    return out


@router.post("/node-types/{node_type_id}/properties", status_code=201, dependencies=[CsrfProtected])
async def add_property_def(
    node_type_id: UUID, body: AddPropertyDefIn, ctx: Member
) -> PropertyDefOut:
    cmd = AddPropertyDef(node_type_id=node_type_id, **body.model_dump())
    out: PropertyDefOut = (await dispatch(ctx, cmd, handle_add_property_def)).value
    return out


@router.patch("/node-types/{node_type_id}/properties/{property_id}", dependencies=[CsrfProtected])
async def update_property_def(
    node_type_id: UUID,
    property_id: UUID,
    body: UpdatePropertyDefIn,
    request: Request,
    ctx: Member,
) -> PropertyDefOut:
    cmd = UpdatePropertyDef(
        node_type_id=node_type_id,
        property_def_id=property_id,
        expected_version=parse_if_match(request),
        **body.model_dump(exclude_unset=True),
    )
    out: PropertyDefOut = (await dispatch(ctx, cmd, handle_update_property_def)).value
    return out
