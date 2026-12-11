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
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict

Orientation = Literal["vertical", "horizontal"]


class GroupDefinitionIn(BaseModel):
    name: GroupLabel
    orientation: Orientation = "vertical"


class GroupDefinitionOut(GroupDefinitionIn):
    id: UUID
    version: int


class CreateGroup(Command):
    name: ClassVar[str] = "graph.create_group"
    definition: GroupDefinitionIn


class UpdateGroup(Command):
    name: ClassVar[str] = "graph.update_group"
    group_id: UUID
    expected_version: int
    definition: GroupDefinitionIn


async def list_groups(ctx: WorkspaceContext) -> list[GroupDefinitionOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        result = await session.execute(
            text(
                "SELECT id, name, orientation, version FROM node_group "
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
            "ON CONFLICT (workspace_id, lower(name)) DO NOTHING "
            "RETURNING id, name, orientation, version"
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


async def update_group(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateGroup
) -> CommandResult:
    ws = ctx.workspace_id
    params = {"ws": ws, "id": cmd.group_id, **cmd.definition.model_dump()}
    result = await session.execute(
        text(
            "SELECT id, name, orientation, version FROM node_group "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        params,
    )
    row = result.mappings().one_or_none()
    if row is None:
        raise NotFound()
    current = GroupDefinitionOut.model_validate(dict(row))
    if current.version != cmd.expected_version:
        raise VersionConflict(current_version=current.version)

    rename = current.name != cmd.definition.name
    orientation_changed = current.orientation != cmd.definition.orientation
    if not rename and not orientation_changed:
        return CommandResult(value=current, target_ids=[current.id], audit=False)

    # The workspace write lock serializes catalog changes and membership edits.
    if rename:
        duplicate = await session.execute(
            text(
                "SELECT 1 FROM node_group WHERE workspace_id = :ws "
                "AND id <> :id AND lower(name) = lower(:name)"
            ),
            params,
        )
        if duplicate.scalar_one_or_none() is not None:
            raise ValidationFailed("A group with that name already exists.", code="duplicate_group")
        await session.execute(
            text("""
                UPDATE node AS n SET
                    groups = ARRAY(
                        SELECT CASE WHEN lower(label) = lower(:old_name)
                               THEN CAST(:name AS text) ELSE label END
                        FROM unnest(n.groups) WITH ORDINALITY AS membership(label, position)
                        ORDER BY position
                    ),
                    version = n.version + 1,
                    updated_at = now(),
                    updated_by = :uid
                WHERE n.workspace_id = :ws AND EXISTS (
                    SELECT 1 FROM unnest(n.groups) AS membership(label)
                    WHERE lower(label) = lower(:old_name)
                )
            """),
            {"ws": ws, "old_name": current.name, "name": cmd.definition.name, "uid": ctx.user_id},
        )

    result = await session.execute(
        text(
            "UPDATE node_group SET name = :name, orientation = :orientation, version = version + 1 "
            "WHERE workspace_id = :ws AND id = :id RETURNING id, name, orientation, version"
        ),
        params,
    )
    group = GroupDefinitionOut.model_validate(dict(result.mappings().one()))
    return CommandResult(
        value=group,
        target_ids=[group.id],
        field_keys=(["name", "groups"] if rename else [])
        + (["orientation"] if orientation_changed else []),
    )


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
