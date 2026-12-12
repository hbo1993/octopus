"""Member reads and human review of staged graph changes."""

from uuid import UUID

from fastapi import APIRouter

from octopus.modules.changesets import service
from octopus.modules.changesets.schemas import (
    ApplyIn,
    ChangeSetOut,
    EditIn,
    StageIn,
    Summary,
    UndoIn,
)
from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}/change-sets", tags=["change-sets"])


@router.get("")
async def list_change_sets(ctx: Member) -> list[Summary]:
    return await service.list_change_sets(ctx)


@router.post("", status_code=201, dependencies=[CsrfProtected])
async def stage_change_set(body: StageIn, ctx: Member) -> ChangeSetOut:
    return (await dispatch(ctx, service.Stage(body=body), service.handle_stage)).value


@router.get("/{change_set_id}")
async def get_change_set(change_set_id: UUID, ctx: Member) -> ChangeSetOut:
    return await service.get_change_set(ctx, change_set_id)


@router.patch("/{change_set_id}", dependencies=[CsrfProtected])
async def edit_change_set(change_set_id: UUID, body: EditIn, ctx: Member) -> ChangeSetOut:
    return (
        await dispatch(ctx, service.Edit(id=change_set_id, body=body), service.handle_edit)
    ).value


@router.post("/{change_set_id}/apply", dependencies=[CsrfProtected])
async def apply_change_set(change_set_id: UUID, body: ApplyIn, ctx: Member) -> ChangeSetOut:
    return (
        await dispatch(ctx, service.Apply(id=change_set_id, body=body), service.handle_apply)
    ).value


@router.post("/{change_set_id}/undo", dependencies=[CsrfProtected])
async def undo_change_set(change_set_id: UUID, body: UndoIn, ctx: Member) -> ChangeSetOut:
    return (
        await dispatch(ctx, service.Undo(id=change_set_id, body=body), service.handle_undo)
    ).value
