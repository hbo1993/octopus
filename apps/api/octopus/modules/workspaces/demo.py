"""Load the bundled synthetic DGE demo through ordinary domain commands."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, ClassVar, NotRequired, TypedDict, cast
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import (
    Command,
    CommandResult,
    WorkspaceContext,
    dispatch,
    dispatch_reviewed,
)
from octopus.modules.graph.commands import (
    CreateNode,
    CreateRelationship,
    handle_create_node,
    handle_create_relationship,
)
from octopus.modules.graph.groups import GroupDefinitionIn, insert_group
from octopus.modules.graph.opportunities import (
    MedpiccUpdate,
    SetMedpiccTags,
    handle_set_medpicc_tags,
)
from octopus.modules.graph.schemas import MedpiccTag, NodeOut
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.ontology.commands import (
    AddParticipantDef,
    AddPropertyDef,
    CreateNodeType,
    CreateRelationshipType,
    handle_add_participant_def,
    handle_add_property_def,
    handle_create_node_type,
    handle_create_relationship_type,
)
from octopus.modules.ontology.schemas import NodeTypeOut, RelationshipTypeOut
from octopus.modules.workspaces.api import Member
from octopus.platform.errors import ForbiddenAction, NotFound, VersionConflict

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["workspaces"])
DGE_FIXTURES = Path(__file__).resolve().parents[5] / "fixtures" / "synthetic" / "dge"
SOURCE = "synthetic_seed"


class Ontology(TypedDict):
    node_types: list[dict[str, Any]]
    relationship_types: list[dict[str, Any]]


class DemoTag(TypedDict):
    opportunity: str
    node: str
    tags: list[MedpiccTag]


class Engagement(TypedDict):
    focus: str
    groups: list[dict[str, Any]]
    entities: list[dict[str, Any]]
    relationships: list[dict[str, Any]]
    opportunity_tags: NotRequired[list[DemoTag]]


class SeedDemo(Command):
    name: ClassVar[str] = "workspace.seed_demo"


class DemoSeedOut(BaseModel):
    focus_node_id: UUID


async def _seed_ontology(session: AsyncSession, ctx: WorkspaceContext, ontology: Ontology) -> None:
    node_types: dict[str, UUID] = {}
    relationship_types: dict[str, UUID] = {}
    for entry in ontology["node_types"]:
        definition = {
            key: value for key, value in entry.items() if key not in {"properties", "participants"}
        }
        cmd = CreateNodeType.model_validate(definition)
        result = await dispatch_reviewed(session, ctx, cmd, handle_create_node_type, source=SOURCE)
        node_type: NodeTypeOut = result.value
        node_types[node_type.key] = node_type.id
        for prop in entry.get("properties", []):
            cmd_prop = AddPropertyDef.model_validate({"node_type_id": node_type.id, **prop})
            await dispatch_reviewed(session, ctx, cmd_prop, handle_add_property_def, source=SOURCE)

    ref_fields = ("source_types", "target_types", "context_types")
    for entry in ontology["relationship_types"]:
        definition = {key: value for key, value in entry.items() if key not in ref_fields}
        for field in ref_fields:
            if entry.get(field) is not None:
                definition[field.replace("_types", "_type_ids")] = [
                    node_types[key] for key in entry[field]
                ]
        cmd_rel = CreateRelationshipType.model_validate(definition)
        result = await dispatch_reviewed(
            session, ctx, cmd_rel, handle_create_relationship_type, source=SOURCE
        )
        rel_type: RelationshipTypeOut = result.value
        relationship_types[rel_type.key] = rel_type.id

    for entry in ontology["node_types"]:
        for part in entry.get("participants", []):
            definition = {key: value for key, value in part.items() if key != "relationship_type"}
            cmd_part = AddParticipantDef.model_validate(
                {
                    **definition,
                    "node_type_id": node_types[entry["key"]],
                    "relationship_type_id": relationship_types[part["relationship_type"]],
                }
            )
            await dispatch_reviewed(
                session, ctx, cmd_part, handle_add_participant_def, source=SOURCE
            )


async def _seed_graph(session: AsyncSession, ctx: WorkspaceContext, data: Engagement) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    for entry in data["groups"]:
        await insert_group(session, ctx.workspace_id, GroupDefinitionIn.model_validate(entry))
    node_ids: dict[str, UUID] = {}
    for entry in data["entities"]:
        definition = {
            key: value for key, value in entry.items() if key not in {"key", "participants"}
        }
        participants = [
            {"role_key": row["role_key"], "node_id": node_ids[row["node"]]}
            for row in entry.get("participants", [])
        ]
        cmd = CreateNode.model_validate({**definition, "participants": participants})
        result = await dispatch_reviewed(session, ctx, cmd, handle_create_node, source=SOURCE)
        node: NodeOut = result.value
        node_ids[entry["key"]] = node.id
    for entry in data["relationships"]:
        definition = {
            key: value for key, value in entry.items() if key not in {"source", "target", "context"}
        }
        cmd_rel = CreateRelationship.model_validate(
            {
                **definition,
                "source_id": node_ids[entry["source"]],
                "target_id": node_ids[entry["target"]],
                "context_node_id": node_ids[entry["context"]] if "context" in entry else None,
            }
        )
        await dispatch_reviewed(session, ctx, cmd_rel, handle_create_relationship, source=SOURCE)
    for entry in data.get("opportunity_tags", []):
        await handle_set_medpicc_tags(
            session,
            ctx,
            SetMedpiccTags(
                opportunity_id=node_ids[entry["opportunity"]],
                node_id=node_ids[entry["node"]],
                update=MedpiccUpdate(tags=entry["tags"], expected_version=0),
            ),
        )
    return node_ids[data["focus"]]


async def handle_seed_demo(
    session: AsyncSession,
    ctx: WorkspaceContext,
    _: SeedDemo,
) -> CommandResult:
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    flag = (
        await session.execute(text("SELECT data_flag FROM workspace WHERE id = :ws"), {"ws": ws})
    ).scalar_one()
    if flag != "synthetic" or ctx.origin != "manual":
        raise ForbiddenAction("The DGE demo is available only in synthetic workspaces.")

    prior = (
        await session.execute(
            text("""
            SELECT n.id FROM audit_event a
            JOIN node n ON n.workspace_id = a.workspace_id AND n.id = a.target_ids[1]
            WHERE a.workspace_id = :ws AND a.command = 'workspace.seed_demo'
              AND n.lifecycle = 'active'
            ORDER BY a.occurred_at DESC LIMIT 1
        """),
            {"ws": ws},
        )
    ).scalar_one_or_none()
    if prior is not None:
        return CommandResult(value=DemoSeedOut(focus_node_id=prior), audit=False)

    populated = (
        await session.execute(
            text("""
            SELECT EXISTS (SELECT 1 FROM node_type WHERE workspace_id = :ws)
                OR EXISTS (SELECT 1 FROM relationship_type WHERE workspace_id = :ws)
        """),
            {"ws": ws},
        )
    ).scalar_one()
    if populated:
        raise VersionConflict("Create an empty synthetic workspace to load this demo.")

    try:
        ontology = cast(
            Ontology, json.loads((DGE_FIXTURES / "ontology.json").read_text(encoding="utf-8"))
        )
        engagement = cast(
            Engagement, json.loads((DGE_FIXTURES / "engagement.json").read_text(encoding="utf-8"))
        )
    except FileNotFoundError:
        raise NotFound(
            "The synthetic demo fixtures are unavailable in this installation."
        ) from None
    await _seed_ontology(session, ctx, ontology)
    focus_id = await _seed_graph(session, ctx, engagement)
    return CommandResult(value=DemoSeedOut(focus_node_id=focus_id), target_ids=[focus_id])


@router.post("/demo-seed", dependencies=[CsrfProtected])
async def seed_demo(ctx: Member) -> DemoSeedOut:
    """Load the bundled DGE engagement into an empty synthetic workspace."""
    return (await dispatch(ctx, SeedDemo(), handle_seed_demo)).value
