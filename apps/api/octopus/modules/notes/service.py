"""Notes on nodes (ADR-0021): useful information that fits no opportunity, milestone or event.

A node type turns notes on with ``has_notes`` (off by default). Each note has text, a claim type
(fact, observation or assumption; observation by default), an optional personal-data marker used
only for display, an author and dates. Editing a note stores its previous text and fields in
``node_note_revision``; the audit event records only IDs and field keys. Undoing an AI-proposed note
archives it. Manual and AI writes use the same commands.
"""

from datetime import datetime
from typing import Annotated, Any, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.queries import fetch_node
from octopus.modules.graph.schemas import UserRef
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControlMultiline

NOTES_POLICY = (
    "Write anything useful, including personal information, but nothing harmful (that could "
    "endanger, discriminate against or expose a person) or disrespectful."
)

type NoteClaimType = Literal["fact", "observation", "assumption"]
type NoteBody = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000), NoControlMultiline
]


class NoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: NoteBody
    claim_type: NoteClaimType = "observation"
    personal: bool = Field(
        default=False, description="Marks the note as personal information in the interface only."
    )
    important: bool = Field(
        default=False, description="An important note is marked on the replay timeline."
    )


class NoteUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: NoteBody | None = None
    claim_type: NoteClaimType | None = None
    personal: bool | None = None
    important: bool | None = None
    expected_version: Annotated[int, Field(ge=1)]


class NoteArchiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_version: Annotated[int, Field(ge=1)]


class NoteOut(BaseModel):
    id: UUID
    node_id: UUID
    body: str
    claim_type: NoteClaimType
    personal: bool
    important: bool
    author: UserRef | None = Field(description="Who wrote the note; null if the account is gone.")
    created_at: datetime
    updated_at: datetime
    edited: bool = Field(description="True when the note was changed after it was written.")
    version: int


class NoteList(BaseModel):
    enabled: bool = Field(description="Whether the node's type has notes turned on.")
    policy: str = Field(description="The one-line notes policy to show on the note form.")
    items: list[NoteOut] = Field(description="Active notes, newest first.")


class AddNote(Command):
    name: ClassVar[str] = "graph.add_note"
    node_id: UUID
    body: NoteIn


class UpdateNote(Command):
    name: ClassVar[str] = "graph.update_note"
    note_id: UUID
    body: NoteUpdateIn


class ArchiveNote(Command):
    """Undo of an added note: archived, never deleted."""

    name: ClassVar[str] = "graph.archive_note"
    note_id: UUID
    expected_version: int


_SELECT = """
    SELECT nn.id, nn.node_id, nn.body, nn.claim_type, nn.personal, nn.important, nn.created_by,
        u.display_name AS author_name, nn.created_at, nn.updated_at, nn.version, nn.lifecycle,
        EXISTS (SELECT 1 FROM node_note_revision r WHERE r.workspace_id = nn.workspace_id
            AND r.note_id = nn.id) AS edited
    FROM node_note nn
    LEFT JOIN user_account u ON u.id = nn.created_by
    WHERE nn.workspace_id = :ws
"""


def _out(row: Any) -> NoteOut:
    author = (
        UserRef(id=row["created_by"], display_name=row["author_name"])
        if row["author_name"] is not None
        else None
    )
    return NoteOut(
        id=row["id"],
        node_id=row["node_id"],
        body=row["body"],
        claim_type=row["claim_type"],
        personal=row["personal"],
        important=row["important"],
        author=author,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        edited=row["edited"],
        version=row["version"],
    )


async def _notes_enabled(session: AsyncSession, ws: UUID, node_id: UUID) -> bool:
    return bool(
        (
            await session.execute(
                text(
                    "SELECT nt.has_notes FROM node n JOIN node_type nt "
                    "ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
                    "WHERE n.workspace_id = :ws AND n.id = :id"
                ),
                {"ws": ws, "id": node_id},
            )
        ).scalar_one_or_none()
    )


async def node_notes(
    session: AsyncSession, ws: UUID, node_id: UUID, *, limit: int | None = None
) -> list[NoteOut]:
    """Active notes of a node whose type has notes on, newest first (none when it is off)."""
    if not await _notes_enabled(session, ws, node_id):
        return []
    rows = (
        await session.execute(
            text(
                _SELECT + " AND nn.node_id = :node AND nn.lifecycle = 'active' "
                "ORDER BY nn.created_at DESC, nn.id LIMIT :limit"
            ),
            {"ws": ws, "node": node_id, "limit": limit},
        )
    ).mappings()
    return [_out(r) for r in rows]


async def list_notes(ctx: WorkspaceContext, node_id: UUID) -> NoteList:
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id) as session:
        await fetch_node(session, ws, node_id)  # NotFound for foreign or missing nodes
        enabled = await _notes_enabled(session, ws, node_id)
        items = await node_notes(session, ws, node_id) if enabled else []
    return NoteList(enabled=enabled, policy=NOTES_POLICY, items=items)


async def fetch_note(session: AsyncSession, ws: UUID, note_id: UUID) -> NoteOut:
    row = (
        (await session.execute(text(_SELECT + " AND nn.id = :id"), {"ws": ws, "id": note_id}))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return _out(row)


def _notes_not_enabled() -> ValidationFailed:
    return ValidationFailed(
        "This node type does not have notes. An administrator can turn them on in the node "
        "type settings.",
        code="notes_not_enabled",
    )


async def handle_add_note(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddNote
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    node = (
        (
            await session.execute(
                text(
                    "SELECT n.lifecycle, nt.has_notes FROM node n JOIN node_type nt "
                    "ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
                    "WHERE n.workspace_id = :ws AND n.id = :id FOR SHARE OF n"
                ),
                {"ws": ws, "id": cmd.node_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if node is None:
        raise NotFound()
    if node["lifecycle"] != "active":
        raise ValidationFailed("Choose an active entity.", code="node_archived")
    if not node["has_notes"]:
        raise _notes_not_enabled()
    note_id = (
        await session.execute(
            text(
                "INSERT INTO node_note (workspace_id, node_id, body, claim_type, personal, "
                "important, created_by, updated_by) VALUES (:ws, :node, :body, :claim_type, "
                ":personal, :important, :uid, :uid) RETURNING id"
            ),
            {"ws": ws, "node": cmd.node_id, "uid": ctx.user_id, **cmd.body.model_dump()},
        )
    ).scalar_one()
    return CommandResult(
        value=await fetch_note(session, ws, note_id),
        target_ids=[note_id, cmd.node_id],
        field_keys=["body", "claim_type", "personal"]
        + (["important"] if cmd.body.important else []),
    )


async def _locked(session: AsyncSession, ws: UUID, note_id: UUID, expected: int) -> Any:
    row = (
        (
            await session.execute(
                text(
                    "SELECT id, node_id, body, claim_type, personal, important, lifecycle, version "
                    "FROM node_note WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": note_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != expected:
        raise VersionConflict("This note changed. Reload before editing.")
    return row


async def _keep_revision(session: AsyncSession, ws: UUID, row: Any, uid: UUID) -> None:
    await session.execute(
        text(
            "INSERT INTO node_note_revision (workspace_id, note_id, body, claim_type, personal, "
            "note_version, replaced_by) VALUES (:ws, :id, :body, :claim_type, :personal, "
            ":version, :uid)"
        ),
        {
            "ws": ws,
            "id": row["id"],
            "body": row["body"],
            "claim_type": row["claim_type"],
            "personal": row["personal"],
            "version": row["version"],
            "uid": uid,
        },
    )


async def handle_update_note(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateNote
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    row = await _locked(session, ws, cmd.note_id, cmd.body.expected_version)
    if row["lifecycle"] != "active":
        raise ValidationFailed("This note was removed.", code="note_archived")
    if not await _notes_enabled(session, ws, row["node_id"]):
        raise _notes_not_enabled()
    node_lifecycle = (
        await session.execute(
            text("SELECT lifecycle FROM node WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": row["node_id"]},
        )
    ).scalar_one()
    if node_lifecycle != "active":
        raise ValidationFailed("Restore the entity before editing its notes.", code="node_archived")
    new = {
        "body": row["body"] if cmd.body.body is None else cmd.body.body,
        "claim_type": row["claim_type"] if cmd.body.claim_type is None else cmd.body.claim_type,
        "personal": row["personal"] if cmd.body.personal is None else cmd.body.personal,
        "important": row["important"] if cmd.body.important is None else cmd.body.important,
    }
    changed = [key for key, value in new.items() if value != row[key]]
    if not changed:
        return CommandResult(
            value=await fetch_note(session, ws, cmd.note_id), target_ids=[cmd.note_id], audit=False
        )
    # The previous text and fields are kept here; the audit event records only the field keys.
    # Flagging a note important alone keeps no revision (its text did not change).
    if set(changed) - {"important"}:
        await _keep_revision(session, ws, row, ctx.user_id)
    await session.execute(
        text(
            "UPDATE node_note SET body = :body, claim_type = :claim_type, personal = :personal, "
            "important = :important, version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": cmd.note_id, "uid": ctx.user_id, **new},
    )
    return CommandResult(
        value=await fetch_note(session, ws, cmd.note_id),
        target_ids=[cmd.note_id, row["node_id"]],
        field_keys=changed,
    )


async def handle_archive_note(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveNote
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    row = await _locked(session, ws, cmd.note_id, cmd.expected_version)
    if row["lifecycle"] == "archived":
        return CommandResult(
            value=await fetch_note(session, ws, cmd.note_id), target_ids=[cmd.note_id], audit=False
        )
    await session.execute(
        text(
            "UPDATE node_note SET lifecycle = 'archived', version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": cmd.note_id, "uid": ctx.user_id},
    )
    return CommandResult(
        value=await fetch_note(session, ws, cmd.note_id),
        target_ids=[cmd.note_id, row["node_id"]],
        field_keys=["lifecycle"],
    )


# --- Notes on relationships -------------------------------------------------------------------
# The same note (text, claim type, author, dates) on one relationship instance, for anything worth
# keeping about how two records relate. Members read, editors write; the audit records IDs and
# field keys only. Removing a note archives it. Adding or removing a note bumps the relationship's
# version, so a delete confirmed on an older preview (which takes the notes with it) is refused.


class RelationshipNoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    body: NoteBody
    claim_type: NoteClaimType = "observation"


class RelationshipNoteOut(BaseModel):
    id: UUID
    relationship_id: UUID
    body: str
    claim_type: NoteClaimType
    author: UserRef | None = Field(description="Who wrote the note; null if the account is gone.")
    created_at: datetime
    version: int


class RelationshipNoteList(BaseModel):
    policy: str = Field(description="The one-line notes policy to show on the note form.")
    items: list[RelationshipNoteOut] = Field(description="Active notes, newest first.")


class AddRelationshipNote(Command):
    name: ClassVar[str] = "graph.add_relationship_note"
    relationship_id: UUID
    body: RelationshipNoteIn


class ArchiveRelationshipNote(Command):
    name: ClassVar[str] = "graph.archive_relationship_note"
    note_id: UUID
    expected_version: int


_REL_SELECT = """
    SELECT rn.id, rn.relationship_id, rn.body, rn.claim_type, rn.created_by,
        u.display_name AS author_name, rn.created_at, rn.version, rn.lifecycle
    FROM relationship_note rn
    LEFT JOIN user_account u ON u.id = rn.created_by
    WHERE rn.workspace_id = :ws
"""


def _rel_out(row: Any) -> RelationshipNoteOut:
    author = (
        UserRef(id=row["created_by"], display_name=row["author_name"])
        if row["author_name"] is not None
        else None
    )
    return RelationshipNoteOut(
        id=row["id"],
        relationship_id=row["relationship_id"],
        body=row["body"],
        claim_type=row["claim_type"],
        author=author,
        created_at=row["created_at"],
        version=row["version"],
    )


async def _relationship_lifecycle(
    session: AsyncSession, ws: UUID, relationship_id: UUID, *, lock: bool = False
) -> str:
    lifecycle = (
        await session.execute(
            text(
                "SELECT lifecycle FROM relationship WHERE workspace_id = :ws AND id = :id"  # noqa: S608
                + (" FOR UPDATE" if lock else "")  # fixed fragment only
            ),
            {"ws": ws, "id": relationship_id},
        )
    ).scalar_one_or_none()
    if lifecycle is None:
        raise NotFound()
    return str(lifecycle)


async def _bump_relationship(session: AsyncSession, ws: UUID, relationship_id: UUID) -> None:
    await session.execute(
        text("UPDATE relationship SET version = version + 1 WHERE workspace_id = :ws AND id = :id"),
        {"ws": ws, "id": relationship_id},
    )


async def fetch_relationship_note(
    session: AsyncSession, ws: UUID, note_id: UUID
) -> RelationshipNoteOut:
    row = (
        (await session.execute(text(_REL_SELECT + " AND rn.id = :id"), {"ws": ws, "id": note_id}))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return _rel_out(row)


async def list_relationship_notes(
    ctx: WorkspaceContext, relationship_id: UUID
) -> RelationshipNoteList:
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id) as session:
        await _relationship_lifecycle(session, ws, relationship_id)  # NotFound when foreign
        rows = (
            await session.execute(
                text(
                    _REL_SELECT + " AND rn.relationship_id = :rel AND rn.lifecycle = 'active' "
                    "ORDER BY rn.created_at DESC, rn.id"
                ),
                {"ws": ws, "rel": relationship_id},
            )
        ).mappings()
        items = [_rel_out(r) for r in rows]
    return RelationshipNoteList(policy=NOTES_POLICY, items=items)


async def handle_add_relationship_note(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AddRelationshipNote
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    if await _relationship_lifecycle(session, ws, cmd.relationship_id, lock=True) != "active":
        raise ValidationFailed(
            "Restore the relationship before adding notes.", code="relationship_archived"
        )
    note_id = (
        await session.execute(
            text(
                "INSERT INTO relationship_note (workspace_id, relationship_id, body, claim_type, "
                "created_by, updated_by) VALUES (:ws, :rel, :body, :claim_type, :uid, :uid) "
                "RETURNING id"
            ),
            {"ws": ws, "rel": cmd.relationship_id, "uid": ctx.user_id, **cmd.body.model_dump()},
        )
    ).scalar_one()
    await _bump_relationship(session, ws, cmd.relationship_id)
    return CommandResult(
        value=await fetch_relationship_note(session, ws, note_id),
        target_ids=[note_id, cmd.relationship_id],
        field_keys=["body", "claim_type"],
    )


async def handle_archive_relationship_note(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveRelationshipNote
) -> CommandResult:
    ws = ctx.workspace_id
    assert ws is not None
    row = (
        (
            await session.execute(
                text(
                    "SELECT relationship_id, lifecycle, version FROM relationship_note "
                    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": cmd.note_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != cmd.expected_version:
        raise VersionConflict("This note changed. Reload before removing it.")
    if row["lifecycle"] == "archived":
        return CommandResult(
            value=await fetch_relationship_note(session, ws, cmd.note_id),
            target_ids=[cmd.note_id],
            audit=False,
        )
    await _relationship_lifecycle(session, ws, row["relationship_id"], lock=True)
    await _bump_relationship(session, ws, row["relationship_id"])
    await session.execute(
        text(
            "UPDATE relationship_note SET lifecycle = 'archived', version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": cmd.note_id, "uid": ctx.user_id},
    )
    return CommandResult(
        value=await fetch_relationship_note(session, ws, cmd.note_id),
        target_ids=[cmd.note_id, row["relationship_id"]],
        field_keys=["lifecycle"],
    )
