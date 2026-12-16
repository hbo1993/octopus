"""Milestones (ADR-0020): the Milestones tab and the progress Octopus AI cites.

A milestone is a node of a type with ``is_milestone``. Its target date is ``starts_on``; its status
is set by people only. Progress is read, never stored: the active event nodes linked to it by a
shown relationship (either direction), counted as confirmed or planned. Owners are the targets
of its active links of an ownership type; dependencies are its active links of an acyclic type to
other milestones.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.queries import _SHOWN  # pyright: ignore[reportPrivateUsage]
from octopus.modules.graph.schemas import (
    ClaimType,
    EventStatus,
    MilestoneRef,
    MilestoneStatus,
    UserRef,
    Verification,
)
from octopus.platform.db import workspace_session


class MilestoneOwner(BaseModel):
    id: UUID
    display_name: str


class MilestoneEvent(BaseModel):
    id: UUID
    display_name: str
    starts_on: date | None
    event_status: EventStatus
    claim_type: ClaimType
    verification: Verification


class MilestoneRow(BaseModel):
    id: UUID
    display_name: str
    milestone_status: MilestoneStatus
    target_date: date | None = Field(description="The milestone's business date (`starts_on`).")
    owner: MilestoneOwner | None = Field(description="Target of its active ownership link, if any.")
    confirmed_events: int = Field(description="Linked events that are confirmed.")
    planned_events: int = Field(description="Linked events still planned.")
    next_date: date | None = Field(
        description="The earliest linked planned event on or after today, if any."
    )
    open_dependencies: list[MilestoneRef] = Field(
        description="Milestones it depends on that are not achieved yet."
    )
    status_changed_at: datetime | None
    status_changed_by: UserRef | None


class MilestoneList(BaseModel):
    items: list[MilestoneRow] = Field(
        description="Sorted by target date (undated last), then name."
    )


_MILESTONES_SQL = text(
    """
    SELECT n.id, n.display_name, n.starts_on,
        coalesce(n.milestone_status, 'not_started') AS milestone_status,
        n.milestone_status_changed_at, n.milestone_status_changed_by, u.display_name AS by_name
    FROM node n
    JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id
        AND nt.is_milestone
    LEFT JOIN user_account u ON u.id = n.milestone_status_changed_by
    WHERE n.workspace_id = :ws AND n.lifecycle = 'active'
    ORDER BY n.starts_on ASC NULLS LAST, lower(n.display_name), n.id
    """
)

_EVENTS_SQL = text(
    f"""
    SELECT DISTINCT m.id AS milestone_id, e.id, e.display_name, e.starts_on,
        coalesce(e.event_status, 'planned') AS event_status,
        e.claim_type::text AS claim_type, e.verification::text AS verification
    FROM relationship r
    JOIN node m ON m.workspace_id = r.workspace_id AND m.id = ANY(:ids)
        AND (r.source_id = m.id OR r.target_id = m.id)
    JOIN node e ON e.workspace_id = r.workspace_id
        AND e.id = CASE WHEN r.source_id = m.id THEN r.target_id ELSE r.source_id END
    JOIN node_type et ON et.workspace_id = e.workspace_id AND et.id = e.node_type_id
        AND et.is_event
    WHERE r.workspace_id = :ws AND e.lifecycle = 'active' AND e.id <> m.id AND {_SHOWN}
    ORDER BY m.id, e.starts_on NULLS LAST, e.id
    """  # noqa: S608 - fixed fragments only
)

_OWNERS_SQL = text(
    f"""
    SELECT DISTINCT ON (r.source_id) r.source_id AS milestone_id, o.id, o.display_name
    FROM relationship r
    JOIN relationship_type rt ON rt.workspace_id = r.workspace_id
        AND rt.id = r.relationship_type_id AND rt.is_ownership
    JOIN node o ON o.workspace_id = r.workspace_id AND o.id = r.target_id
        AND o.lifecycle = 'active'
    WHERE r.workspace_id = :ws AND r.source_id = ANY(:ids) AND {_SHOWN}
    ORDER BY r.source_id, r.created_at DESC, r.id
    """  # noqa: S608 - fixed fragments only
)

_DEPENDENCIES_SQL = text(
    f"""
    SELECT r.source_id AS milestone_id, d.id, d.display_name,
        coalesce(d.milestone_status, 'not_started') AS milestone_status
    FROM relationship r
    JOIN relationship_type rt ON rt.workspace_id = r.workspace_id
        AND rt.id = r.relationship_type_id AND rt.is_acyclic
    JOIN node d ON d.workspace_id = r.workspace_id AND d.id = r.target_id
        AND d.lifecycle = 'active'
    JOIN node_type dt ON dt.workspace_id = d.workspace_id AND dt.id = d.node_type_id
        AND dt.is_milestone
    WHERE r.workspace_id = :ws AND r.source_id = ANY(:ids) AND r.source_id <> r.target_id
        AND {_SHOWN}
        AND coalesce(d.milestone_status, 'not_started') <> 'achieved'
    ORDER BY r.source_id, lower(d.display_name), d.id
    """  # noqa: S608 - fixed fragments only
)


async def milestone_events(
    session: AsyncSession, ws: UUID, ids: list[UUID]
) -> dict[UUID, list[MilestoneEvent]]:
    """The events linked to each milestone, by date (undated last)."""
    out: dict[UUID, list[MilestoneEvent]] = {i: [] for i in ids}
    if not ids:
        return out
    for r in (await session.execute(_EVENTS_SQL, {"ws": ws, "ids": ids})).mappings():
        out[r["milestone_id"]].append(
            MilestoneEvent(
                id=r["id"],
                display_name=r["display_name"],
                starts_on=r["starts_on"],
                event_status=r["event_status"],
                claim_type=r["claim_type"],
                verification=r["verification"],
            )
        )
    return out


def _next_date(events: list[MilestoneEvent], today: date) -> date | None:
    upcoming = [
        e.starts_on
        for e in events
        if e.event_status == "planned" and e.starts_on is not None and e.starts_on >= today
    ]
    return min(upcoming) if upcoming else None


async def list_milestones(ctx: WorkspaceContext) -> MilestoneList:
    ws = ctx.workspace_id
    assert ws is not None
    async with workspace_session(ws, ctx.user_id) as s:
        rows = (await s.execute(_MILESTONES_SQL, {"ws": ws})).mappings().all()
        ids = [r["id"] for r in rows]
        today: date = (await s.execute(text("SELECT current_date"))).scalar_one()
        events = await milestone_events(s, ws, ids)
        owners: dict[UUID, MilestoneOwner] = {}
        deps: dict[UUID, list[MilestoneRef]] = {i: [] for i in ids}
        if ids:
            for r in (await s.execute(_OWNERS_SQL, {"ws": ws, "ids": ids})).mappings():
                owner = MilestoneOwner(id=r["id"], display_name=r["display_name"])
                owners[r["milestone_id"]] = owner
            for r in (await s.execute(_DEPENDENCIES_SQL, {"ws": ws, "ids": ids})).mappings():
                deps[r["milestone_id"]].append(
                    MilestoneRef(
                        id=r["id"],
                        display_name=r["display_name"],
                        milestone_status=r["milestone_status"],
                    )
                )
    return MilestoneList(items=[_row(r, events, owners, deps, today) for r in rows])


def _row(
    r: Any,
    events: dict[UUID, list[MilestoneEvent]],
    owners: dict[UUID, MilestoneOwner],
    deps: dict[UUID, list[MilestoneRef]],
    today: date,
) -> MilestoneRow:
    linked = events[r["id"]]
    by = r["milestone_status_changed_by"]
    return MilestoneRow(
        id=r["id"],
        display_name=r["display_name"],
        milestone_status=r["milestone_status"],
        target_date=r["starts_on"],
        owner=owners.get(r["id"]),
        confirmed_events=sum(e.event_status == "confirmed" for e in linked),
        planned_events=sum(e.event_status == "planned" for e in linked),
        next_date=_next_date(linked, today),
        open_dependencies=deps[r["id"]],
        status_changed_at=r["milestone_status_changed_at"],
        status_changed_by=None
        if by is None or r["by_name"] is None
        else UserRef(id=by, display_name=r["by_name"]),
    )
