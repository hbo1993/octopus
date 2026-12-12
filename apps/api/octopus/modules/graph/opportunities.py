"""Workspace-scoped MEDPICC annotations, stored independently of graph relationships."""

from typing import Annotated, ClassVar
from uuid import UUID

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.rules import lock_nodes
from octopus.modules.graph.schemas import MedpiccAssignment, MedpiccTag
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict


class MedpiccUpdate(BaseModel):
    tags: list[MedpiccTag] = Field(max_length=8)
    expected_version: Annotated[int, Field(ge=0)]

    @field_validator("tags")
    @classmethod
    def distinct(cls, tags: list[MedpiccTag]) -> list[MedpiccTag]:
        if len(tags) != len(set(tags)):
            raise ValueError("Choose each MEDPICC tag once.")
        return tags


class SetMedpiccTags(Command):
    name: ClassVar[str] = "graph.set_medpicc_tags"
    opportunity_id: UUID
    node_id: UUID
    update: MedpiccUpdate


async def require_opportunity(session: AsyncSession, ws: UUID, id: UUID) -> None:
    found = (
        await session.execute(
            text("""
        SELECT n.id FROM node n
        JOIN node_type t ON t.workspace_id = n.workspace_id AND t.id = n.node_type_id
        WHERE n.workspace_id = :ws AND n.id = :id
            AND n.lifecycle = 'active' AND t.key = 'opportunity' AND t.archived_at IS NULL
    """),
            {"ws": ws, "id": id},
        )
    ).scalar_one_or_none()
    if found is None:
        raise NotFound()


async def get_medpicc_assignment(
    ctx: WorkspaceContext, opportunity_id: UUID, node_id: UUID
) -> MedpiccAssignment:
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id) as session:
        await require_opportunity(session, ws, opportunity_id)
        row = (
            (
                await session.execute(
                    text("""
            SELECT coalesce(t.tags, '{}') AS tags, coalesce(t.version, 0) AS version
            FROM node n LEFT JOIN opportunity_tag t ON t.workspace_id = n.workspace_id
                AND t.node_id = n.id AND t.opportunity_id = :op
            WHERE n.workspace_id = :ws AND n.id = :node AND n.lifecycle = 'active'
        """),
                    {"ws": ws, "op": opportunity_id, "node": node_id},
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise NotFound()
        return MedpiccAssignment.model_validate(row)


async def handle_set_medpicc_tags(
    session: AsyncSession, ctx: WorkspaceContext, cmd: SetMedpiccTags
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    await require_opportunity(session, ws, cmd.opportunity_id)
    nodes = await lock_nodes(session, ws, [cmd.opportunity_id, cmd.node_id])
    if any(node["lifecycle"] != "active" for node in nodes.values()):
        raise NotFound()
    if cmd.opportunity_id == cmd.node_id:
        raise ValidationFailed("Choose another entity to tag.")
    params = {
        "ws": ws,
        "op": cmd.opportunity_id,
        "node": cmd.node_id,
        "tags": cmd.update.tags,
        "version": cmd.update.expected_version,
    }
    current = (
        await session.execute(
            text("""
        SELECT tags, version FROM opportunity_tag
        WHERE workspace_id = :ws AND opportunity_id = :op AND node_id = :node
    """),
            params,
        )
    ).one_or_none()
    if cmd.update.expected_version != (current.version if current else 0):
        raise VersionConflict("These MEDPICC tags have changed.")
    if cmd.update.tags == (current.tags if current else []):
        return CommandResult(
            value=MedpiccAssignment(tags=cmd.update.tags, version=cmd.update.expected_version),
            audit=False,
        )
    version = (
        await session.execute(
            text("""
        INSERT INTO opportunity_tag (workspace_id, opportunity_id, node_id, tags)
        VALUES (:ws, :op, :node, CAST(:tags AS text[]))
        ON CONFLICT (workspace_id, opportunity_id, node_id) DO UPDATE
            SET tags = EXCLUDED.tags, version = opportunity_tag.version + 1
            WHERE opportunity_tag.version = :version
        RETURNING version
    """),
            params,
        )
    ).scalar_one_or_none()
    if version is None:
        raise VersionConflict("These MEDPICC tags have changed.")
    return CommandResult(
        value=MedpiccAssignment(tags=cmd.update.tags, version=version),
        target_ids=[cmd.opportunity_id, cmd.node_id],
        field_keys=["medpicc_tags"],
    )
