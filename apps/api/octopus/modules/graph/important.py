"""Important events and notes, for the replay timeline: what a period was in the project's life.

An event counts at its business date (``starts_on``); a note at the day it was written. Only
active items on active records are listed. Members read it (viewers included); every row is
filtered by the active workspace (and RLS), so a foreign workspace's items never appear.
"""

from __future__ import annotations

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import text

from octopus.modules.commands.bus import WorkspaceContext
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed

IMPORTANT_LIMIT = 200
_TITLE_CHARS = 120


class ImportantItem(BaseModel):
    kind: Literal["event", "note"]
    id: UUID
    date: date
    title: str = Field(description="The event's name, or the note's first line (shortened).")
    record_id: UUID = Field(description="The event itself, or the record the note is on.")
    record_name: str


class ImportantList(BaseModel):
    items: list[ImportantItem] = Field(description="Oldest first; at most 200.")
    truncated: bool


_SQL = text(
    """
    SELECT * FROM (
        SELECT 'event' AS kind, n.id, n.starts_on AS day, n.display_name AS title,
            n.id AS record_id, n.display_name AS record_name
        FROM node n JOIN node_type nt ON nt.workspace_id = n.workspace_id
            AND nt.id = n.node_type_id AND nt.is_event
        WHERE n.workspace_id = :ws AND n.is_important AND n.lifecycle = 'active'
            AND n.starts_on IS NOT NULL
            AND (CAST(:start AS date) IS NULL OR n.starts_on >= :start)
            AND (CAST(:end AS date) IS NULL OR n.starts_on <= :end)
        UNION ALL
        SELECT 'note', nn.id, CAST(nn.created_at AS date), nn.body, n.id, n.display_name
        FROM node_note nn JOIN node n ON n.workspace_id = nn.workspace_id AND n.id = nn.node_id
        JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id
            AND nt.has_notes
        WHERE nn.workspace_id = :ws AND nn.important AND nn.lifecycle = 'active'
            AND n.lifecycle = 'active'
            AND (CAST(:start AS date) IS NULL OR CAST(nn.created_at AS date) >= :start)
            AND (CAST(:end AS date) IS NULL OR CAST(nn.created_at AS date) <= :end)
    ) items
    ORDER BY day, kind, id
    LIMIT :limit
    """
)


def _first_line(body: str) -> str:
    line = next((part.strip() for part in body.splitlines() if part.strip()), "")
    return line if len(line) <= _TITLE_CHARS else line[: _TITLE_CHARS - 1].rstrip() + "…"


async def list_important(
    ctx: WorkspaceContext, start: date | None, end: date | None
) -> ImportantList:
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    if start is not None and end is not None and start > end:
        raise ValidationFailed("The start must not be after the end.", code="range_order")
    async with workspace_session(ws, ctx.user_id) as session:
        rows = (
            (
                await session.execute(
                    _SQL, {"ws": ws, "start": start, "end": end, "limit": IMPORTANT_LIMIT + 1}
                )
            )
            .mappings()
            .all()
        )
    items = [
        ImportantItem(
            kind=r["kind"],
            id=r["id"],
            date=r["day"],
            title=_first_line(r["title"]) if r["kind"] == "note" else r["title"],
            record_id=r["record_id"],
            record_name=r["record_name"],
        )
        for r in rows[:IMPORTANT_LIMIT]
    ]
    return ImportantList(items=items, truncated=len(rows) > IMPORTANT_LIMIT)
