"""Ontology routes. Reads need membership; writes go through the command bus (admin only)."""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.ontology import queries
from octopus.modules.ontology.commands import (
    AddParticipantDef,
    AddPropertyDef,
    ArchiveNodeType,
    ArchiveRelationshipType,
    CreateNodeType,
    CreateRelationshipType,
    DeletePropertyDef,
    ReorderPropertyDefs,
    RestoreNodeType,
    RestoreRelationshipType,
    UpdateNodeType,
    UpdateParticipantDef,
    UpdatePropertyDef,
    UpdateRelationshipType,
    handle_add_participant_def,
    handle_add_property_def,
    handle_archive_node_type,
    handle_archive_relationship_type,
    handle_create_node_type,
    handle_create_relationship_type,
    handle_delete_property_def,
    handle_reorder_property_defs,
    handle_restore_node_type,
    handle_restore_relationship_type,
    handle_update_node_type,
    handle_update_participant_def,
    handle_update_property_def,
    handle_update_relationship_type,
)
from octopus.modules.ontology.schemas import (
    AddParticipantDefIn,
    AddPropertyDefIn,
    CreateNodeTypeIn,
    CreateRelationshipTypeIn,
    DeletedPropertyDefOut,
    DeletePropertyDefIn,
    NodeTypeOut,
    ParticipantDefOut,
    PropertyDefOut,
    PropertyDeleteImpactOut,
    PropertyOrderIn,
    RelationshipTypeOut,
    UpdateNodeTypeIn,
    UpdateParticipantDefIn,
    UpdatePropertyDefIn,
    UpdateRelationshipTypeIn,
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


@router.get("/node-types/{node_type_id}/properties/{property_id}/impact")
async def get_property_impact(
    node_type_id: UUID, property_id: UUID, ctx: Member
) -> PropertyDeleteImpactOut:
    """Delete preview: how many entities have a value for the property (a count, never values)
    and the confirmation fingerprint."""
    return await queries.get_property_impact(ctx, node_type_id, property_id)


@router.post(
    "/node-types/{node_type_id}/properties/{property_id}/delete", dependencies=[CsrfProtected]
)
async def delete_property_def(
    node_type_id: UUID,
    property_id: UUID,
    request: Request,
    ctx: Member,
    body: DeletePropertyDefIn | None = None,
) -> DeletedPropertyDefOut:
    """Permanently delete a property and all its values (admin). `If-Match` is the property's
    version. Without `confirm_fingerprint`: 409 `confirmation_required`, code
    `preview_required`; with a fingerprint that no longer matches: code `preview_stale`."""
    cmd = DeletePropertyDef(
        node_type_id=node_type_id,
        property_def_id=property_id,
        expected_version=parse_if_match(request),
        confirm_fingerprint=body.confirm_fingerprint if body else None,
    )
    out: DeletedPropertyDefOut = (await dispatch(ctx, cmd, handle_delete_property_def)).value
    return out


@router.put("/node-types/{node_type_id}/property-order", dependencies=[CsrfProtected])
async def reorder_property_defs(
    node_type_id: UUID, body: PropertyOrderIn, ctx: Member
) -> NodeTypeOut:
    """Set the order of the type's active properties (admin), as shown in properties panels."""
    cmd = ReorderPropertyDefs(node_type_id=node_type_id, **body.model_dump())
    out: NodeTypeOut = (await dispatch(ctx, cmd, handle_reorder_property_defs)).value
    return out


@router.post(
    "/node-types/{node_type_id}/participants", status_code=201, dependencies=[CsrfProtected]
)
async def add_participant_def(
    node_type_id: UUID, body: AddParticipantDefIn, ctx: Member
) -> ParticipantDefOut:
    cmd = AddParticipantDef(node_type_id=node_type_id, **body.model_dump())
    out: ParticipantDefOut = (await dispatch(ctx, cmd, handle_add_participant_def)).value
    return out


@router.patch(
    "/node-types/{node_type_id}/participants/{participant_id}", dependencies=[CsrfProtected]
)
async def update_participant_def(
    node_type_id: UUID,
    participant_id: UUID,
    body: UpdateParticipantDefIn,
    request: Request,
    ctx: Member,
) -> ParticipantDefOut:
    cmd = UpdateParticipantDef(
        node_type_id=node_type_id,
        participant_id=participant_id,
        expected_version=parse_if_match(request),
        **body.model_dump(exclude_unset=True),
    )
    out: ParticipantDefOut = (await dispatch(ctx, cmd, handle_update_participant_def)).value
    return out


@router.get("/relationship-types")
async def list_relationship_types(
    ctx: Member, include_archived: Annotated[bool, Query()] = False
) -> list[RelationshipTypeOut]:
    return await queries.list_relationship_types(ctx, include_archived)


@router.post("/relationship-types", status_code=201, dependencies=[CsrfProtected])
async def create_relationship_type(
    body: CreateRelationshipTypeIn, ctx: Member
) -> RelationshipTypeOut:
    cmd = CreateRelationshipType(**body.model_dump())
    out: RelationshipTypeOut = (await dispatch(ctx, cmd, handle_create_relationship_type)).value
    return out


@router.patch("/relationship-types/{relationship_type_id}", dependencies=[CsrfProtected])
async def update_relationship_type(
    relationship_type_id: UUID, body: UpdateRelationshipTypeIn, request: Request, ctx: Member
) -> RelationshipTypeOut:
    cmd = UpdateRelationshipType(
        relationship_type_id=relationship_type_id,
        expected_version=parse_if_match(request),
        **body.model_dump(exclude_unset=True),
    )
    out: RelationshipTypeOut = (await dispatch(ctx, cmd, handle_update_relationship_type)).value
    return out


@router.post("/relationship-types/{relationship_type_id}/archive", dependencies=[CsrfProtected])
async def archive_relationship_type(
    relationship_type_id: UUID, request: Request, ctx: Member
) -> RelationshipTypeOut:
    cmd = ArchiveRelationshipType(
        relationship_type_id=relationship_type_id, expected_version=parse_if_match(request)
    )
    out: RelationshipTypeOut = (await dispatch(ctx, cmd, handle_archive_relationship_type)).value
    return out


@router.post("/relationship-types/{relationship_type_id}/restore", dependencies=[CsrfProtected])
async def restore_relationship_type(
    relationship_type_id: UUID, request: Request, ctx: Member
) -> RelationshipTypeOut:
    cmd = RestoreRelationshipType(
        relationship_type_id=relationship_type_id, expected_version=parse_if_match(request)
    )
    out: RelationshipTypeOut = (await dispatch(ctx, cmd, handle_restore_relationship_type)).value
    return out
