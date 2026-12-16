"""Client entries (ADR-0022): an ordered list of workspace-level information about the client.

Entries hold what applies to the whole engagement and belongs to no single node: the engagement
overview, rules of engagement, the sponsor's stated priorities. They are client context, not graph
facts, so they are never nodes or relationships. Each has a title, text, a claim type (fact,
observation, assumption or proposal; observation by default), an author and dates. Editing keeps
the previous title, text and claim type in ``client_entry_revision``; the audit event records only
IDs and field keys. Removing an entry archives it. Manual, creation-time and AI-proposed writes use
the same commands.
"""

from datetime import datetime
from typing import Annotated, Any, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.schemas import UserRef
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl, NoControlMultiline

MAX_ENTRIES = 50
# At creation: 20 full entries stay under the 256 KB request body limit.
MAX_CREATION_ENTRIES = 20

type ClientClaimType = Literal["fact", "observation", "assumption", "proposal"]
type EntryTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), NoControl
]
type EntryBody = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000), NoControlMultiline
]


class ClientEntryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: EntryTitle
    body: EntryBody
    claim_type: ClientClaimType = "observation"


class ClientEntryUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: EntryTitle | None = None
    body: EntryBody | None = None
    claim_type: ClientClaimType | None = None
    position: Annotated[int | None, Field(ge=0, description="New place in the list, from 0.")] = (
        None
    )
    expected_version: Annotated[int, Field(ge=1)]


class ClientEntryArchiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: Annotated[int, Field(ge=1)]


class ClientEntryOut(BaseModel):
    id: UUID
    position: int
    title: str
    body: str
    claim_type: ClientClaimType
    author: UserRef | None = Field(description="Who wrote the entry; null if the account is gone.")
    created_at: datetime
    updated_at: datetime
    edited: bool = Field(description="True when the entry was changed after it was written.")
    archived: bool
    version: int


class AddClientEntry(Command):
    name: ClassVar[str] = "client.add_entry"
    body: ClientEntryIn


class UpdateClientEntry(Command):
    name: ClassVar[str] = "client.update_entry"
    entry_id: UUID
    body: ClientEntryUpdateIn


class ArchiveClientEntry(Command):
    name: ClassVar[str] = "client.archive_entry"
    entry_id: UUID
    expected_version: int


_SELECT = """
    SELECT ce.id, ce.position, ce.title, ce.body, ce.claim_type, ce.created_by,
        u.display_name AS author_name, ce.created_at, ce.updated_at, ce.version, ce.lifecycle
    FROM client_entry ce
    LEFT JOIN user_account u ON u.id = ce.created_by
    WHERE ce.workspace_id = :ws
"""


def _out(row: Any) -> ClientEntryOut:
    author = (
        UserRef(id=row["created_by"], display_name=row["author_name"])
        if row["author_name"] is not None
        else None
    )
    return ClientEntryOut(
        id=row["id"],
        position=row["position"],
        title=row["title"],
        body=row["body"],
        claim_type=row["claim_type"],
        author=author,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        edited=row["updated_at"] > row["created_at"],
        archived=row["lifecycle"] == "archived",
        version=row["version"],
    )


async def active_entries(session: AsyncSession, ws: UUID) -> list[ClientEntryOut]:
    rows = (
        await session.execute(
            text(_SELECT + " AND ce.lifecycle = 'active' ORDER BY ce.position, ce.created_at"),
            {"ws": ws},
        )
    ).mappings()
    return [_out(r) for r in rows]


async def list_entries(ctx: WorkspaceContext) -> list[ClientEntryOut]:
    """Active entries in their order. Every member can read them."""
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id) as session:
        return await active_entries(session, ws)


async def fetch_entry(session: AsyncSession, ws: UUID, entry_id: UUID) -> ClientEntryOut:
    row = (
        (await session.execute(text(_SELECT + " AND ce.id = :id"), {"ws": ws, "id": entry_id}))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return _out(row)


async def _active_ids(session: AsyncSession, ws: UUID) -> list[UUID]:
    """Active entry IDs in order, locked so concurrent reorders and inserts serialize."""
    return list(
        (
            await session.execute(
                text(
                    "SELECT id FROM client_entry WHERE workspace_id = :ws AND lifecycle = 'active' "
                    "ORDER BY position, created_at FOR UPDATE"
                ),
                {"ws": ws},
            )
        ).scalars()
    )


async def _renumber(session: AsyncSession, ws: UUID, ordered: list[UUID]) -> None:
    for index, entry_id in enumerate(ordered):
        await session.execute(
            text(
                "UPDATE client_entry SET position = :p WHERE workspace_id = :ws AND id = :id "
                "AND position <> :p"
            ),
            {"ws": ws, "id": entry_id, "p": index},
        )


async def handle_add_client_entry(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddClientEntry
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    ordered = await _active_ids(session, ws)
    if len(ordered) >= MAX_ENTRIES:
        raise ValidationFailed(
            f"A workspace holds at most {MAX_ENTRIES} client entries. Remove one first.",
            code="client_entries_full",
        )
    entry_id = (
        await session.execute(
            text(
                "INSERT INTO client_entry (workspace_id, position, title, body, claim_type, "
                "created_by, updated_by) VALUES (:ws, :position, :title, :body, :claim_type, "
                ":uid, :uid) RETURNING id"
            ),
            {"ws": ws, "position": len(ordered), "uid": ctx.user_id, **cmd.body.model_dump()},
        )
    ).scalar_one()
    return CommandResult(
        value=await fetch_entry(session, ws, entry_id),
        target_ids=[entry_id],
        field_keys=["title", "body", "claim_type", "position"],
    )


async def _locked(session: AsyncSession, ws: UUID, entry_id: UUID, expected: int) -> Any:
    row = (
        (
            await session.execute(
                text(
                    "SELECT id, title, body, claim_type, lifecycle, version "
                    "FROM client_entry WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": entry_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != expected:
        raise VersionConflict("This client entry changed. Reload before editing.")
    return row


async def handle_update_client_entry(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateClientEntry
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    ordered = await _active_ids(session, ws)  # lock order: list first, then the entry
    row = await _locked(session, ws, cmd.entry_id, cmd.body.expected_version)
    if row["lifecycle"] != "active":
        raise ValidationFailed("This client entry was removed.", code="client_entry_archived")
    new = {
        "title": row["title"] if cmd.body.title is None else cmd.body.title,
        "body": row["body"] if cmd.body.body is None else cmd.body.body,
        "claim_type": row["claim_type"] if cmd.body.claim_type is None else cmd.body.claim_type,
    }
    changed = [key for key, value in new.items() if value != row[key]]
    moved = False
    if cmd.body.position is not None:
        target = min(cmd.body.position, len(ordered) - 1)
        if ordered.index(cmd.entry_id) != target:
            ordered.remove(cmd.entry_id)
            ordered.insert(target, cmd.entry_id)
            await _renumber(session, ws, ordered)
            moved = True
    if not changed and not moved:
        return CommandResult(
            value=await fetch_entry(session, ws, cmd.entry_id),
            target_ids=[cmd.entry_id],
            audit=False,
        )
    if changed:
        # The previous text is kept here; the audit event records only the field keys.
        await session.execute(
            text(
                "INSERT INTO client_entry_revision (workspace_id, entry_id, title, body, "
                "claim_type, entry_version, replaced_by) VALUES (:ws, :id, :title, :body, "
                ":claim_type, :version, :uid)"
            ),
            {
                "ws": ws,
                "id": cmd.entry_id,
                "title": row["title"],
                "body": row["body"],
                "claim_type": row["claim_type"],
                "version": row["version"],
                "uid": ctx.user_id,
            },
        )
        await session.execute(
            text(
                "UPDATE client_entry SET title = :title, body = :body, claim_type = :claim_type, "
                "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": cmd.entry_id, "uid": ctx.user_id, **new},
        )
    await session.execute(
        text("UPDATE client_entry SET version = version + 1 WHERE workspace_id = :ws AND id = :id"),
        {"ws": ws, "id": cmd.entry_id},
    )
    return CommandResult(
        value=await fetch_entry(session, ws, cmd.entry_id),
        target_ids=[cmd.entry_id],
        field_keys=[*changed, *(["position"] if moved else [])],
    )


async def handle_archive_client_entry(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveClientEntry
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    ordered = await _active_ids(session, ws)
    row = await _locked(session, ws, cmd.entry_id, cmd.expected_version)
    if row["lifecycle"] == "archived":
        return CommandResult(
            value=await fetch_entry(session, ws, cmd.entry_id),
            target_ids=[cmd.entry_id],
            audit=False,
        )
    await session.execute(
        text(
            "UPDATE client_entry SET lifecycle = 'archived', version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": cmd.entry_id, "uid": ctx.user_id},
    )
    await _renumber(session, ws, [i for i in ordered if i != cmd.entry_id])
    return CommandResult(
        value=await fetch_entry(session, ws, cmd.entry_id),
        target_ids=[cmd.entry_id],
        field_keys=["lifecycle"],
    )


async def previous_text(session: AsyncSession, ws: UUID, entry_id: UUID, version: int) -> Any:
    """The title, text and claim type an entry had at ``version`` (for undo), or None."""
    return (
        (
            await session.execute(
                text(
                    "SELECT title, body, claim_type FROM client_entry_revision "
                    "WHERE workspace_id = :ws AND entry_id = :id AND entry_version = :v "
                    "ORDER BY replaced_at DESC LIMIT 1"
                ),
                {"ws": ws, "id": entry_id, "v": version},
            )
        )
        .mappings()
        .one_or_none()
    )
