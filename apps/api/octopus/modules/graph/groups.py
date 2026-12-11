"""Workspace group definitions and membership validation."""

from __future__ import annotations

from typing import ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.schemas import GroupLabel
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed

Orientation = Literal["vertical", "horizontal"]


class GroupDefinitionIn(BaseModel):
    name: GroupLabel
    orientation: Orientation = "vertical"


class GroupDefinitionOut(GroupDefinitionIn):
    id: UUID


class CreateGroup(Command):
    name: ClassVar[str] = "graph.create_group"
    definition: GroupDefinitionIn


async def list_groups(ctx: WorkspaceContext) -> list[GroupDefinitionOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        result = await session.execute(
            text(
                "SELECT id, name, orientation FROM node_group "
                "WHERE workspace_id = :ws ORDER BY lower(name), id"
            ),
            {"ws": ctx.workspace_id},
        )
        return [GroupDefinitionOut.model_validate(dict(row)) for row in result.mappings()]


async def insert_group(
    session: AsyncSession,
    ws: UUID,
    definition: GroupDefinitionIn,
) -> GroupDefinitionOut | None:
    result = await session.execute(
        text(
            "INSERT INTO node_group (workspace_id, name, orientation) "
            "VALUES (:ws, :name, :orientation) "
            "ON CONFLICT (workspace_id, lower(name)) DO NOTHING RETURNING id, name, orientation"
        ),
        {"ws": ws, **definition.model_dump()},
    )
    row = result.mappings().one_or_none()
    return GroupDefinitionOut.model_validate(dict(row)) if row is not None else None


async def create_group(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateGroup
) -> CommandResult:
    if ctx.workspace_id is None:
        raise NotFound()
    group = await insert_group(session, ctx.workspace_id, cmd.definition)
    if group is None:
        raise ValidationFailed("A group with that name already exists.", code="duplicate_group")
    return CommandResult(value=group, target_ids=[group.id], field_keys=["name", "orientation"])


async def resolve_groups(session: AsyncSession, ws: UUID, labels: list[str]) -> list[str]:
    if not labels:
        return []
    result = await session.execute(
        text(
            "SELECT g.name FROM unnest(CAST(:labels AS text[])) "
            "WITH ORDINALITY AS input(label, idx) "
            "LEFT JOIN node_group g ON g.workspace_id = :ws AND lower(g.name) = lower(input.label) "
            "ORDER BY input.idx"
        ),
        {"ws": ws, "labels": labels},
    )
    names = list(result.scalars())
    if any(name is None for name in names):
        raise ValidationFailed("Choose groups from this workspace.", code="unknown_group")
    return list(dict.fromkeys(name for name in names if name is not None))
