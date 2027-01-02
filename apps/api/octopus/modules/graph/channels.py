"""Event channels: how an event (an interaction) happened, e.g. Meeting, Call, Email (ADR-0026).

A per-workspace list managed by administrators only (schema: manual, never an AI tool, never in a
Change Set). Every member reads it. Archiving a channel keeps the value on the events that hold
it; it only can't be newly chosen. Names are unique per workspace (case-insensitive).
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, ClassVar, Final
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.ontology.schemas import Icon, IconOut
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl

ChannelName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60), NoControl
]
MAX_CHANNELS: Final = 50
# Seeded for every new workspace (and by migrations 0048 and 0055 for existing ones).
DEFAULT_CHANNELS: Final[tuple[tuple[str, str], ...]] = (
    ("Meeting", "users"),
    ("Call", "phone"),
    ("Email", "mail"),
    ("Chat", "message-square"),
    ("Workshop", "lightbulb"),
    ("Work", "wrench"),
)


class EventChannelOut(BaseModel):
    id: UUID
    name: str
    icon_key: IconOut
    position: int
    archived: bool = Field(description="Archived channels stay on events but can't be chosen.")
    version: int


class EventChannelIn(BaseModel):
    name: ChannelName
    icon_key: Icon


class EventChannelUpdateIn(BaseModel):
    name: ChannelName | None = None
    icon_key: Icon | None = None
    archived: bool | None = Field(default=None, description="Archive (true) or restore (false).")

    @model_validator(mode="after")
    def _non_empty(self) -> EventChannelUpdateIn:
        for name in ("name", "icon_key", "archived"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        if not self.model_fields_set & {"name", "icon_key", "archived"}:
            raise ValueError("At least one field is required")
        return self


class EventChannelOrderIn(BaseModel):
    channel_ids: list[UUID] = Field(
        max_length=MAX_CHANNELS, description="Every channel of the workspace, in the new order."
    )


class CreateEventChannel(Command):
    name: ClassVar[str] = "graph.create_event_channel"
    body: EventChannelIn


class UpdateEventChannel(Command):
    name: ClassVar[str] = "graph.update_event_channel"
    channel_id: UUID
    expected_version: int
    body: EventChannelUpdateIn


class ReorderEventChannels(Command):
    name: ClassVar[str] = "graph.reorder_event_channels"
    channel_ids: list[UUID]


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


def _out(row: Any) -> EventChannelOut:
    archived_at: datetime | None = row["archived_at"]
    return EventChannelOut(
        id=row["id"],
        name=row["name"],
        icon_key=row["icon_key"],
        position=row["position"],
        archived=archived_at is not None,
        version=row["version"],
    )


_COLS = "id, name, icon_key, position, archived_at, version"


async def fetch_channels(session: AsyncSession, ws: UUID) -> list[EventChannelOut]:
    rows = await session.execute(
        text(
            f"SELECT {_COLS} FROM event_channel WHERE workspace_id = :ws "  # noqa: S608
            "ORDER BY position, lower(name), id"
        ),
        {"ws": ws},
    )
    return [_out(r) for r in rows.mappings()]


async def list_channels(ctx: WorkspaceContext) -> list[EventChannelOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        return await fetch_channels(session, _ws(ctx))


async def _row(session: AsyncSession, ws: UUID, channel_id: UUID) -> dict[str, Any]:
    row = (
        (
            await session.execute(
                text(
                    f"SELECT {_COLS} FROM event_channel "  # noqa: S608
                    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": channel_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return dict(row)


async def _check_name(
    session: AsyncSession, ws: UUID, name: str, exclude: UUID | None = None
) -> None:
    taken = (
        await session.execute(
            text(
                "SELECT 1 FROM event_channel WHERE workspace_id = :ws "
                "AND lower(name) = lower(:name) AND (CAST(:ex AS uuid) IS NULL OR id <> :ex)"
            ),
            {"ws": ws, "name": name, "ex": exclude},
        )
    ).scalar_one_or_none()
    if taken is not None:
        raise ValidationFailed(
            "A channel with that name already exists.",
            code="duplicate_channel",
            errors=[
                {
                    "loc": ["body", "name"],
                    "code": "duplicate_channel",
                    "msg": "A channel with that name already exists.",
                }
            ],
        )


async def insert_channel(session: AsyncSession, ws: UUID, name: str, icon_key: str) -> UUID:
    return UUID(
        str(
            (
                await session.execute(
                    text(
                        "INSERT INTO event_channel (workspace_id, name, icon_key, position) "
                        "VALUES (:ws, :name, :icon, (SELECT coalesce(max(position) + 1, 0) "
                        "FROM event_channel WHERE workspace_id = :ws)) RETURNING id"
                    ),
                    {"ws": ws, "name": name, "icon": icon_key},
                )
            ).scalar_one()
        )
    )


async def seed_default_channels(session: AsyncSession, ws: UUID) -> None:
    for name, icon in DEFAULT_CHANNELS:
        await insert_channel(session, ws, name, icon)


async def _fetch_one(session: AsyncSession, ws: UUID, channel_id: UUID) -> EventChannelOut:
    found = next((c for c in await fetch_channels(session, ws) if c.id == channel_id), None)
    if found is None:
        raise NotFound()
    return found


async def create_event_channel(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateEventChannel
) -> CommandResult:
    ws = _ws(ctx)
    count = (
        await session.execute(
            text("SELECT count(*) FROM event_channel WHERE workspace_id = :ws"), {"ws": ws}
        )
    ).scalar_one()
    if count >= MAX_CHANNELS:
        raise ValidationFailed(
            f"A workspace has at most {MAX_CHANNELS} channels.", code="too_many_channels"
        )
    await _check_name(session, ws, cmd.body.name)
    channel_id = await insert_channel(session, ws, cmd.body.name, cmd.body.icon_key)
    return CommandResult(
        value=await _fetch_one(session, ws, channel_id),
        target_ids=[channel_id],
        field_keys=["name", "icon_key"],
    )


async def update_event_channel(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateEventChannel
) -> CommandResult:
    """Rename, change the icon, archive or restore. Events keep their channel either way."""
    ws = _ws(ctx)
    row = await _row(session, ws, cmd.channel_id)
    if row["version"] != cmd.expected_version:
        raise VersionConflict(current_version=row["version"])
    changed: list[str] = []
    name, icon, archived = str(row["name"]), str(row["icon_key"]), row["archived_at"] is not None
    if cmd.body.name is not None and cmd.body.name != name:
        await _check_name(session, ws, cmd.body.name, exclude=cmd.channel_id)
        name = cmd.body.name
        changed.append("name")
    if cmd.body.icon_key is not None and cmd.body.icon_key != icon:
        icon = cmd.body.icon_key
        changed.append("icon_key")
    if cmd.body.archived is not None and cmd.body.archived != archived:
        archived = cmd.body.archived
        changed.append("archived")
    if changed:
        await session.execute(
            text(
                "UPDATE event_channel SET name = :name, icon_key = :icon, "
                "archived_at = CASE WHEN :archived THEN coalesce(archived_at, now()) END, "
                "version = version + 1, updated_at = now() WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": cmd.channel_id, "name": name, "icon": icon, "archived": archived},
        )
    return CommandResult(
        value=await _fetch_one(session, ws, cmd.channel_id),
        target_ids=[cmd.channel_id],
        field_keys=changed,
        audit=bool(changed),
    )


async def reorder_event_channels(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ReorderEventChannels
) -> CommandResult:
    ws = _ws(ctx)
    current = [
        UUID(str(r))
        for r in (
            await session.execute(
                text("SELECT id FROM event_channel WHERE workspace_id = :ws FOR UPDATE"),
                {"ws": ws},
            )
        ).scalars()
    ]
    if len(cmd.channel_ids) != len(set(cmd.channel_ids)) or set(cmd.channel_ids) != set(current):
        raise ValidationFailed(
            "List every channel of this workspace exactly once.", code="invalid_channel_order"
        )
    await session.execute(
        text(
            "UPDATE event_channel c SET position = o.pos - 1, version = c.version + 1, "
            "updated_at = now() FROM unnest(CAST(:ids AS uuid[])) WITH ORDINALITY AS o(id, pos) "
            "WHERE c.workspace_id = :ws AND c.id = o.id AND c.position <> o.pos - 1"
        ),
        {"ws": ws, "ids": cmd.channel_ids},
    )
    return CommandResult(
        value=await fetch_channels(session, ws),
        target_ids=list(cmd.channel_ids),
        field_keys=["position"],
    )


# --- Use on events ------------------------------------------------------------------------


def channel_error(code: str, msg: str) -> ValidationFailed:
    return ValidationFailed(
        msg, code=code, errors=[{"loc": ["event_channel_id"], "code": code, "msg": msg}]
    )


async def check_assignable_channel(session: AsyncSession, ws: UUID, channel_id: UUID) -> None:
    """A channel of this workspace that is not archived (foreign IDs behave as unknown)."""
    archived = (
        await session.execute(
            text(
                "SELECT archived_at IS NOT NULL FROM event_channel "
                "WHERE workspace_id = :ws AND id = :id FOR SHARE"
            ),
            {"ws": ws, "id": channel_id},
        )
    ).scalar_one_or_none()
    if archived is None:
        raise channel_error("unknown_channel", "Choose a channel from this workspace.")
    if archived:
        raise channel_error("channel_archived", "This channel is archived. Choose another one.")


async def channel_id_by_name(session: AsyncSession, ws: UUID, name: str) -> UUID | None:
    """An active channel by case-insensitive name (import, Octopilot); None when unknown."""
    found = (
        await session.execute(
            text(
                "SELECT id FROM event_channel WHERE workspace_id = :ws "
                "AND lower(name) = lower(:name) AND archived_at IS NULL"
            ),
            {"ws": ws, "name": " ".join(name.split())},
        )
    ).scalar_one_or_none()
    return None if found is None else UUID(str(found))
