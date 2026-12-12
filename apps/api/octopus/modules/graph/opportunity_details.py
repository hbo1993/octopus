"""Opportunity forms share the graph's nodes and MEDPICC assignments."""

from datetime import date
from typing import Annotated, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.commands import (
    CreateNode,
    UpdateNode,
    handle_create_node,
    handle_update_node,
)
from octopus.modules.graph.opportunities import (
    MedpiccUpdate,
    SetMedpiccTags,
    handle_set_medpicc_tags,
    require_opportunity,
)
from octopus.modules.graph.queries import fetch_node
from octopus.modules.graph.schemas import ClaimIn, DisplayName, MedpiccTag
from octopus.modules.ontology.commands import CreateNodeType, handle_create_node_type
from octopus.platform.db import workspace_session
from octopus.platform.errors import VersionConflict
from octopus.platform.text import NoControlMultiline

Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=6000), NoControlMultiline]
StakeholderRole = Literal["champion", "economic_buyer"]
STAKEHOLDER_ROLES: tuple[StakeholderRole, ...] = ("champion", "economic_buyer")


class OpportunityNotes(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description: Note = ""
    identify_pain: Note = ""
    metrics: Note = ""
    decision_criteria: Note = ""
    decision_process: Note = ""
    paper_process: Note = ""
    competition: Note = ""


class OpportunityInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: DisplayName
    notes: OpportunityNotes = Field(default_factory=OpportunityNotes)
    champion: list[UUID] = Field(default_factory=list, max_length=100)
    economic_buyer: list[UUID] = Field(default_factory=list, max_length=100)


class OpportunityCreateIn(OpportunityInput):
    starts_on: date | None = None
    acknowledge_duplicates: bool = False


class OpportunityUpdateIn(OpportunityInput):
    expected_version: Annotated[int, Field(ge=0)]
    expected_node_version: Annotated[int, Field(ge=1)]
    previous_champion: list[UUID]
    previous_economic_buyer: list[UUID]


class Stakeholder(BaseModel):
    id: UUID
    display_name: str


class OpportunityDetails(BaseModel):
    id: UUID
    display_name: str
    node_version: int
    version: int
    notes: OpportunityNotes
    champion: list[Stakeholder]
    economic_buyer: list[Stakeholder]


class CreateOpportunity(Command):
    name: ClassVar[str] = "graph.create_opportunity"
    body: OpportunityCreateIn
    claim: ClaimIn | None = None


class UpdateOpportunity(Command):
    name: ClassVar[str] = "graph.update_opportunity"
    opportunity_id: UUID
    body: OpportunityUpdateIn


async def _stakeholders(session: AsyncSession, ws: UUID, op: UUID):
    return (
        await session.execute(
            text("""
                SELECT n.id, n.display_name, t.tags, t.version
                FROM opportunity_tag t
                JOIN node n ON n.workspace_id = t.workspace_id AND n.id = t.node_id
                WHERE t.workspace_id = :ws AND t.opportunity_id = :op
                    AND n.lifecycle = 'active'
                ORDER BY lower(n.display_name), n.id
            """),
            {"ws": ws, "op": op},
        )
    ).all()


async def fetch_opportunity(
    session: AsyncSession, ws: UUID, opportunity_id: UUID
) -> OpportunityDetails:
    node = await fetch_node(session, ws, opportunity_id)
    row = (
        await session.execute(
            text("""
                SELECT notes, version FROM opportunity_details
                WHERE workspace_id = :ws AND opportunity_id = :op
            """),
            {"ws": ws, "op": opportunity_id},
        )
    ).one_or_none()
    stakeholders = await _stakeholders(session, ws, opportunity_id)
    return OpportunityDetails(
        id=node.id,
        display_name=node.display_name,
        node_version=node.version,
        version=row.version if row else 0,
        notes=OpportunityNotes.model_validate(row.notes) if row else OpportunityNotes(),
        champion=[
            Stakeholder(id=s.id, display_name=s.display_name)
            for s in stakeholders
            if "champion" in s.tags
        ],
        economic_buyer=[
            Stakeholder(id=s.id, display_name=s.display_name)
            for s in stakeholders
            if "economic_buyer" in s.tags
        ],
    )


async def get_opportunity(ctx: WorkspaceContext, opportunity_id: UUID) -> OpportunityDetails:
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await require_opportunity(session, ws, opportunity_id)
        return await fetch_opportunity(session, ws, opportunity_id)


async def _save(
    session: AsyncSession, ctx: WorkspaceContext, op: UUID, body: OpportunityInput
) -> OpportunityDetails:
    ws = ctx.workspace_id
    assert ws is not None
    await session.execute(
        text("""
            INSERT INTO opportunity_details (workspace_id, opportunity_id, notes)
            VALUES (:ws, :op, CAST(:notes AS jsonb))
            ON CONFLICT (workspace_id, opportunity_id) DO UPDATE
                SET notes = EXCLUDED.notes, version = opportunity_details.version + 1
        """),
        {"ws": ws, "op": op, "notes": body.notes.model_dump_json()},
    )
    champions = set(body.champion)
    buyers = set(body.economic_buyer)
    current = {row.id: row for row in await _stakeholders(session, ws, op)}
    edited = {
        row.id for row in current.values() if any(role in row.tags for role in STAKEHOLDER_ROLES)
    }
    for node_id in sorted(edited | champions | buyers):
        row = current.get(node_id)
        previous: list[MedpiccTag] = row.tags if row else []
        tags: list[MedpiccTag] = [
            tag
            for tag in previous
            if (tag != "champion" or node_id in champions)
            and (tag != "economic_buyer" or node_id in buyers)
        ]
        if node_id in champions and "champion" not in tags:
            tags.append("champion")
        if node_id in buyers and "economic_buyer" not in tags:
            tags.append("economic_buyer")
        if tags != previous:
            await handle_set_medpicc_tags(
                session,
                ctx,
                SetMedpiccTags(
                    opportunity_id=op,
                    node_id=node_id,
                    update=MedpiccUpdate(tags=tags, expected_version=row.version if row else 0),
                ),
            )
    return await fetch_opportunity(session, ws, op)


async def handle_create_opportunity(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateOpportunity
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    type_id = (
        await session.execute(
            text("SELECT id FROM node_type WHERE workspace_id = :ws AND key = 'opportunity'"),
            {"ws": ws},
        )
    ).scalar_one_or_none()
    created_type_ids = []
    if type_id is None:
        # This command installs only the built-in type, under the workspace write lock.
        created_type = await handle_create_node_type(
            session,
            ctx,
            CreateNodeType(key="opportunity", label="Opportunity", icon="target", color="#B8860B"),
        )
        created_type_ids = created_type.target_ids
    created = await handle_create_node(
        session,
        ctx,
        CreateNode(
            node_type_key="opportunity",
            display_name=cmd.body.display_name,
            starts_on=cmd.body.starts_on,
            acknowledge_duplicates=cmd.body.acknowledge_duplicates,
            claim=cmd.claim,
        ),
    )
    opportunity_id = created.target_ids[0]
    value = await _save(session, ctx, opportunity_id, cmd.body)
    return CommandResult(
        value=value,
        target_ids=[opportunity_id, *created_type_ids],
        field_keys=[*created.field_keys, "notes", "medpicc_tags"],
    )


async def handle_update_opportunity(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateOpportunity
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    op = cmd.opportunity_id
    await require_opportunity(session, ws, op)
    current = await fetch_opportunity(session, ws, op)
    body = cmd.body
    if (
        current.version != body.expected_version
        or current.node_version != body.expected_node_version
        or {s.id for s in current.champion} != set(body.previous_champion)
        or {s.id for s in current.economic_buyer} != set(body.previous_economic_buyer)
    ):
        raise VersionConflict("This opportunity changed. Reload before editing.")
    if current.display_name != body.display_name:
        node = await fetch_node(session, ws, op)
        await handle_update_node(
            session,
            ctx,
            UpdateNode(
                node_id=op,
                expected_version=current.node_version,
                display_name=body.display_name,
                mode="draft" if node.saved_as_draft else "active",
            ),
        )
    value = await _save(session, ctx, op, body)
    return CommandResult(
        value=value, target_ids=[op], field_keys=["display_name", "notes", "medpicc_tags"]
    )
