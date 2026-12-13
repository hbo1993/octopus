"""Tasks share workspace authorization and link to existing graph entities."""

from datetime import date
from typing import Annotated, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.queries import fetch_node
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl

type TaskStatus = Literal["open", "in_progress", "done", "archived"]
type TaskTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), NoControl
]


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: TaskTitle
    status: TaskStatus = "open"
    due_on: date | None = None
    assignee_id: UUID | None = None
    related_node_id: UUID | None = None


class TaskUpdateIn(TaskInput):
    expected_version: Annotated[int, Field(ge=1)]


class TaskOut(TaskInput):
    id: UUID
    version: int
    assignee_name: str | None
    related_node_name: str | None


class CreateTask(Command):
    name: ClassVar[str] = "graph.create_task"
    body: TaskInput


class UpdateTask(Command):
    name: ClassVar[str] = "graph.update_task"
    task_id: UUID
    body: TaskUpdateIn


_SELECT = """
    SELECT t.id, t.title, t.status, t.due_on, t.assignee_id, t.related_node_id, t.version,
           assignee.display_name AS assignee_name, related.display_name AS related_node_name
    FROM task t
    LEFT JOIN node assignee
        ON assignee.workspace_id = t.workspace_id AND assignee.id = t.assignee_id
    LEFT JOIN node related
        ON related.workspace_id = t.workspace_id AND related.id = t.related_node_id
    WHERE t.workspace_id = :ws
"""


async def list_tasks(
    ctx: WorkspaceContext,
    *,
    related_node_id: UUID | None = None,
    limit: int | None = None,
) -> list[TaskOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        rows = (
            await session.execute(
                text(
                    _SELECT
                    + """
                    AND t.status <> 'archived'
                    AND (CAST(:related AS uuid) IS NULL OR t.related_node_id = :related)
                    ORDER BY t.due_on NULLS LAST, t.title, t.id
                    LIMIT :limit
                """
                ),
                {"ws": ctx.workspace_id, "related": related_node_id, "limit": limit},
            )
        ).mappings()
        return [TaskOut.model_validate(dict(row)) for row in rows]


async def fetch_task(session: AsyncSession, ws: UUID, task_id: UUID) -> TaskOut:
    found = (
        (await session.execute(text(_SELECT + " AND t.id = :id"), {"ws": ws, "id": task_id}))
        .mappings()
        .one_or_none()
    )
    if found is None:
        raise NotFound()
    return TaskOut.model_validate(dict(found))


async def _validate_links(
    session: AsyncSession, ws: UUID, body: TaskInput, current: TaskOut | None = None
) -> None:
    if body.assignee_id and (current is None or current.assignee_id != body.assignee_id):
        assignee = await fetch_node(session, ws, body.assignee_id)
        if assignee.lifecycle != "active":
            raise ValidationFailed("Choose an active entity as the assignee.")
    if body.related_node_id and (
        current is None or current.related_node_id != body.related_node_id
    ):
        related = await fetch_node(session, ws, body.related_node_id)
        if related.lifecycle != "active":
            raise ValidationFailed("Choose an active related entity.")


async def handle_create_task(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateTask
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    if cmd.body.status == "archived":
        raise ValidationFailed("Choose an active status for a new task.")
    await _validate_links(session, ws, cmd.body)
    task_id = (
        await session.execute(
            text("""
        INSERT INTO task (workspace_id, title, status, due_on, assignee_id, related_node_id)
        VALUES (:ws, :title, :status, :due_on, :assignee_id, :related_node_id)
        RETURNING id
    """),
            {"ws": ws, **cmd.body.model_dump()},
        )
    ).scalar_one()
    return CommandResult(value=await fetch_task(session, ws, task_id), target_ids=[task_id])


async def handle_update_task(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateTask
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    current = await fetch_task(session, ws, cmd.task_id)
    if current.version != cmd.body.expected_version:
        raise VersionConflict("This task changed. Reload before editing.")
    await _validate_links(session, ws, cmd.body, current)
    values = cmd.body.model_dump(exclude={"expected_version"})
    if values == current.model_dump(include=set(values)):
        return CommandResult(value=current, target_ids=[cmd.task_id], audit=False)
    result = await session.execute(
        text("""
        UPDATE task SET title = :title, status = :status, due_on = :due_on,
            assignee_id = :assignee_id, related_node_id = :related_node_id, version = version + 1
        WHERE workspace_id = :ws AND id = :id AND version = :expected_version
        RETURNING id
    """),
        {"ws": ws, "id": cmd.task_id, **cmd.body.model_dump()},
    )
    if result.scalar_one_or_none() is None:
        raise VersionConflict("This task changed. Reload before editing.")
    return CommandResult(value=await fetch_task(session, ws, cmd.task_id), target_ids=[cmd.task_id])
