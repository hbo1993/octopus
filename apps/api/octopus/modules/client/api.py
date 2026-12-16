"""Client entries: manual reads and writes use the same commands as reviewed AI proposals."""

from uuid import UUID

from fastapi import APIRouter

from octopus.modules.client.service import (
    AddClientEntry,
    ArchiveClientEntry,
    ClientEntryArchiveIn,
    ClientEntryIn,
    ClientEntryOut,
    ClientEntryUpdateIn,
    UpdateClientEntry,
    handle_add_client_entry,
    handle_archive_client_entry,
    handle_update_client_entry,
    list_entries,
)
from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.workspaces.api import Member

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["client"])


@router.get("/client-entries")
async def get_client_entries(ctx: Member) -> list[ClientEntryOut]:
    """The workspace's active client entries, in order. Viewers can read them."""
    return await list_entries(ctx)


@router.post("/client-entries", status_code=201, dependencies=[CsrfProtected])
async def add_client_entry(body: ClientEntryIn, ctx: Member) -> ClientEntryOut:
    """Add an entry at the end of the list."""
    return (await dispatch(ctx, AddClientEntry(body=body), handle_add_client_entry)).value


@router.patch("/client-entries/{entry_id}", dependencies=[CsrfProtected])
async def update_client_entry(
    entry_id: UUID, body: ClientEntryUpdateIn, ctx: Member
) -> ClientEntryOut:
    """Edit or move an entry. Earlier text is kept as a revision; the audit records field keys."""
    return (
        await dispatch(
            ctx, UpdateClientEntry(entry_id=entry_id, body=body), handle_update_client_entry
        )
    ).value


@router.post("/client-entries/{entry_id}/archive", dependencies=[CsrfProtected])
async def archive_client_entry(
    entry_id: UUID, body: ClientEntryArchiveIn, ctx: Member
) -> ClientEntryOut:
    """Remove an entry from the list. It is archived, not deleted; its revisions stay."""
    return (
        await dispatch(
            ctx,
            ArchiveClientEntry(entry_id=entry_id, expected_version=body.expected_version),
            handle_archive_client_entry,
        )
    ).value
