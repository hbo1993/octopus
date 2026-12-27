"""Notes on nodes: manual reads and writes use the same commands as reviewed AI proposals."""

from uuid import UUID

from fastapi import APIRouter

from octopus.modules.commands.bus import dispatch
from octopus.modules.identity.deps import CsrfProtected
from octopus.modules.notes.service import (
    AddNote,
    AddRelationshipNote,
    ArchiveNote,
    ArchiveRelationshipNote,
    NoteArchiveIn,
    NoteIn,
    NoteList,
    NoteOut,
    NoteUpdateIn,
    RelationshipNoteIn,
    RelationshipNoteList,
    RelationshipNoteOut,
    UpdateNote,
    handle_add_note,
    handle_add_relationship_note,
    handle_archive_note,
    handle_archive_relationship_note,
    handle_update_note,
    list_notes,
    list_relationship_notes,
)
from octopus.modules.workspaces.api import Member

router = APIRouter(prefix="/api/v1/workspaces/{workspace_id}", tags=["notes"])


@router.get("/nodes/{node_id}/notes")
async def get_notes(node_id: UUID, ctx: Member) -> NoteList:
    """The node's active notes, newest first, with the notes policy line. Viewers can read them."""
    return await list_notes(ctx, node_id)


@router.post("/nodes/{node_id}/notes", status_code=201, dependencies=[CsrfProtected])
async def add_note(node_id: UUID, body: NoteIn, ctx: Member) -> NoteOut:
    return (await dispatch(ctx, AddNote(node_id=node_id, body=body), handle_add_note)).value


@router.patch("/notes/{note_id}", dependencies=[CsrfProtected])
async def update_note(note_id: UUID, body: NoteUpdateIn, ctx: Member) -> NoteOut:
    """Edit a note. Its previous text is kept as a revision; the audit records field keys only."""
    return (await dispatch(ctx, UpdateNote(note_id=note_id, body=body), handle_update_note)).value


@router.post("/notes/{note_id}/archive", dependencies=[CsrfProtected])
async def archive_note(note_id: UUID, body: NoteArchiveIn, ctx: Member) -> NoteOut:
    """Remove a note from the record. It is archived, not deleted; its revisions stay."""
    return (
        await dispatch(
            ctx,
            ArchiveNote(note_id=note_id, expected_version=body.expected_version),
            handle_archive_note,
        )
    ).value


@router.get("/relationships/{relationship_id}/notes")
async def get_relationship_notes(relationship_id: UUID, ctx: Member) -> RelationshipNoteList:
    """A relationship's active notes, newest first. Viewers can read them."""
    return await list_relationship_notes(ctx, relationship_id)


@router.post(
    "/relationships/{relationship_id}/notes", status_code=201, dependencies=[CsrfProtected]
)
async def add_relationship_note(
    relationship_id: UUID, body: RelationshipNoteIn, ctx: Member
) -> RelationshipNoteOut:
    cmd = AddRelationshipNote(relationship_id=relationship_id, body=body)
    return (await dispatch(ctx, cmd, handle_add_relationship_note)).value


@router.post("/relationship-notes/{note_id}/archive", dependencies=[CsrfProtected])
async def archive_relationship_note(
    note_id: UUID, body: NoteArchiveIn, ctx: Member
) -> RelationshipNoteOut:
    """Remove a relationship note: archived, not deleted."""
    cmd = ArchiveRelationshipNote(note_id=note_id, expected_version=body.expected_version)
    return (await dispatch(ctx, cmd, handle_archive_relationship_note)).value
