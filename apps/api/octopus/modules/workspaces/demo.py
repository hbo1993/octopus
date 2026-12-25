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
from octopus.modules.graph.groups import (
    DEFAULT_CATEGORY,
    GroupDefinitionIn,
    default_category_id,
    insert_category,
    insert_group,
)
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
    UpdateNodeType,
    handle_add_participant_def,
    handle_add_property_def,
    handle_create_node_type,
    handle_create_relationship_type,
    handle_update_node_type,
)
from octopus.modules.ontology.queries import fetch_node_type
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
    assert ctx.workspace_id is not None
    for entry in ontology["node_types"]:
        definition = {
            key: value for key, value in entry.items() if key not in {"properties", "participants"}
        }
        built_in = await _built_in_type(session, ctx.workspace_id, definition)
        if built_in is not None:
            # Event, Milestone and Person are built in: the demo dresses the existing type.
            changes = {
                k: v
                for k, v in definition.items()
                if k not in {"key", "is_event", "is_milestone", "is_person"}
            }
            update = UpdateNodeType.model_validate(
                {"node_type_id": built_in.id, "expected_version": built_in.version, **changes}
            )
            result = await dispatch_reviewed(
                session, ctx, update, handle_update_node_type, source=SOURCE
            )
        else:
            cmd = CreateNodeType.model_validate(definition)
            result = await dispatch_reviewed(
                session, ctx, cmd, handle_create_node_type, source=SOURCE
            )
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


async def _built_in_type(
    session: AsyncSession, ws: UUID, definition: dict[str, Any]
) -> NodeTypeOut | None:
    flag = next((f for f in ("is_event", "is_milestone", "is_person") if definition.get(f)), None)
    if flag is None:
        return None
    found = (
        await session.execute(
            text(
                f"SELECT id FROM node_type WHERE workspace_id = :ws AND {flag} "  # noqa: S608
                "AND archived_at IS NULL ORDER BY created_at, id LIMIT 1"
            ),
            {"ws": ws},
        )
    ).scalar_one_or_none()
    return None if found is None else await fetch_node_type(session, ws, found)


async def _seed_groups(session: AsyncSession, ws: UUID, data: Engagement) -> None:
    """Each group goes into its category (default "Company"), which applies to the types of the
    demo records that hold its values."""
    type_ids = {
        row["key"]: row["id"]
        for row in (
            await session.execute(
                text("SELECT key, id FROM node_type WHERE workspace_id = :ws"), {"ws": ws}
            )
        ).mappings()
    }
    categories: dict[str, list[UUID]] = {}
    group_category: dict[str, str] = {}
    for entry in data["groups"]:
        name = str(entry.get("category", DEFAULT_CATEGORY))
        group_category[entry["name"].casefold()] = name
        categories.setdefault(name, [])
    for entity in data["entities"]:
        for label in entity.get("groups", []):
            types = categories[group_category[label.casefold()]]
            if type_ids[entity["node_type_key"]] not in types:
                types.append(type_ids[entity["node_type_key"]])
    ids: dict[str, UUID] = {}
    for name, types in categories.items():
        existing = await default_category_id(session, ws) if name == DEFAULT_CATEGORY else None
        if existing is None:
            ids[name] = await insert_category(session, ws, name, types)
            continue
        ids[name] = existing
        await session.execute(
            text(
                "UPDATE group_category SET node_type_ids = ARRAY(SELECT DISTINCT unnest("
                "node_type_ids || CAST(:types AS uuid[]))), version = version + 1 "
                "WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": existing, "types": types},
        )
    for entry in data["groups"]:
        definition = GroupDefinitionIn.model_validate(
            {k: v for k, v in entry.items() if k != "category"}
        )
        await insert_group(
            session, ws, definition, ids[str(entry.get("category", DEFAULT_CATEGORY))]
        )


async def _seed_graph(session: AsyncSession, ctx: WorkspaceContext, data: Engagement) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    await _seed_groups(session, ctx.workspace_id, data)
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
    if ctx.origin != "manual":
        raise ForbiddenAction("The DGE demo is loaded by a person.")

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
            SELECT EXISTS (SELECT 1 FROM node_type WHERE workspace_id = :ws
                           AND NOT (is_event OR is_milestone OR is_person))
                OR EXISTS (SELECT 1 FROM node WHERE workspace_id = :ws)
                OR EXISTS (SELECT 1 FROM relationship_type WHERE workspace_id = :ws)
        """),
            {"ws": ws},
        )
    ).scalar_one()
    if populated:
        raise VersionConflict("Create an empty workspace to load this demo.")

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
    """Load the bundled synthetic DGE engagement into an empty workspace."""
    return (await dispatch(ctx, SeedDemo(), handle_seed_demo)).value
