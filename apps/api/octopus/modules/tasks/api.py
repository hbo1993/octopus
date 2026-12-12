"""Manual task management uses the same commands as reviewed chat requests."""

from uuid import UUID

from fastapi import APIRouter

from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.tasks.service import (
    CreateTask,
    TaskInput,
    TaskOut,
    TaskUpdateIn,
    UpdateTask,
    handle_create_task,
    handle_update_task,
    list_tasks,
)
from octopus.modules.workspaces.api import Member

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/tasks", tags=["tasks"])


@router.get("")
async def get_tasks(ctx: Member) -> list[TaskOut]:
    return await list_tasks(ctx)


@router.post("", status_code=201, dependencies=[CsrfProtected])
async def create_task(body: TaskInput, ctx: Member) -> TaskOut:
    return (await dispatch(ctx, CreateTask(body=body), handle_create_task)).value


@router.patch("/{task_id}", dependencies=[CsrfProtected])
async def update_task(task_id: UUID, body: TaskUpdateIn, ctx: Member) -> TaskOut:
    return (await dispatch(ctx, UpdateTask(task_id=task_id, body=body), handle_update_task)).value
