"""Tasks share workspace authorization and link to existing graph entities."""

from datetime import date, timedelta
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
    event_id: UUID | None = Field(
        default=None,
        description=(
            "Set on the task created for a planned event: confirming the event marks it done and "
            "moving the event moves its due date. Marking it done does not confirm the event."
        ),
    )


class CreateTask(Command):
    name: ClassVar[str] = "graph.create_task"
    body: TaskInput


class UpdateTask(Command):
    name: ClassVar[str] = "graph.update_task"
    task_id: UUID
    body: TaskUpdateIn


_SELECT = """
    SELECT t.id, t.title, t.status, t.due_on, t.assignee_id, t.related_node_id, t.version,
           t.event_id,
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


# --- Event confirmation tasks: created and kept in step by the node commands (same transaction).

EVENT_TASK_PREFIX = "Confirm: "


def event_task_due(event_date: date | None) -> date | None:
    """Due the day after the event's business date."""
    return event_date + timedelta(days=1) if event_date else None


async def create_event_task(
    session: AsyncSession,
    ws: UUID,
    *,
    event_id: UUID,
    event_title: str,
    event_date: date | None,
    assignee_id: UUID | None,
) -> UUID:
    title = (EVENT_TASK_PREFIX + event_title)[:200]
    return (
        await session.execute(
            text("""
        INSERT INTO task (workspace_id, title, status, due_on, assignee_id, related_node_id,
                          event_id)
        VALUES (:ws, :title, 'open', :due_on, :assignee_id, :event_id, :event_id)
        RETURNING id
    """),
            {
                "ws": ws,
                "title": title,
                "due_on": event_task_due(event_date),
                "assignee_id": assignee_id,
                "event_id": event_id,
            },
        )
    ).scalar_one()


async def sync_event_task(
    session: AsyncSession,
    ws: UUID,
    event_id: UUID,
    *,
    event_date: date | None,
    status: str,
    status_changed: bool,
) -> UUID | None:
    """Move the task's due date with the event; confirming closes it, un-confirming reopens it.

    Never touches an archived task. Returns the task ID when the task changed.
    """
    return (
        await session.execute(
            text("""
        UPDATE task SET
            due_on = :due_on,
            status = CASE
                WHEN :changed AND :status = 'confirmed' THEN 'done'
                WHEN :changed AND :status = 'planned' AND status = 'done' THEN 'open'
                ELSE status END,
            version = version + 1
        WHERE workspace_id = :ws AND event_id = :event_id AND status <> 'archived'
            AND (due_on IS DISTINCT FROM :due_on
                 OR (:changed AND :status = 'confirmed' AND status <> 'done')
                 OR (:changed AND :status = 'planned' AND status = 'done'))
        RETURNING id
    """),
            {
                "ws": ws,
                "event_id": event_id,
                "due_on": event_task_due(event_date),
                "status": status,
                "changed": status_changed,
            },
        )
    ).scalar_one_or_none()


async def has_event_task(session: AsyncSession, ws: UUID, event_id: UUID) -> bool:
    return (
        await session.execute(
            text("SELECT 1 FROM task WHERE workspace_id = :ws AND event_id = :event_id"),
            {"ws": ws, "event_id": event_id},
        )
    ).first() is not None
