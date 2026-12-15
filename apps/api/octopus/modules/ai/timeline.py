"""Read-only timeline recap over workspace graph history (used by the replay view)."""

import json
from asyncio import timeout
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import text

from octopus.modules.ai.schemas import ChatTimeline, TimelineChange
from octopus.modules.ai.service import AiUnavailable
from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.replay import ReplaySnapshot, fetch_replay_moments, fetch_replay_snapshot
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed

_START = timedelta(microseconds=1)
_STEP_LIMIT = 24
_CHANGE_LIMIT = 24

# Also catch records that were entered after sign-in and backdated to before it.
_RECORDED = text("""
    SELECT 'node' AS kind, id, display_name AS label, created_at, starts_on AS effective,
           created_at AS view_at
      FROM node WHERE workspace_id = :ws AND created_at > :start AND created_at < :end
        AND starts_on::timestamp AT TIME ZONE 'UTC' <= :start
    UNION ALL
    SELECT 'relationship', r.id,
           concat(s.display_name, ' → ', rt.forward_label, ' → ', t.display_name),
           r.created_at, r.valid_from,
           least(r.created_at, (r.valid_to + interval '1 day - 1 microsecond') AT TIME ZONE 'UTC')
      FROM relationship r
      JOIN relationship_type rt
        ON (rt.workspace_id, rt.id) = (r.workspace_id, r.relationship_type_id)
      JOIN node s ON (s.workspace_id, s.id) = (r.workspace_id, r.source_id)
      JOIN node t ON (t.workspace_id, t.id) = (r.workspace_id, r.target_id)
      WHERE r.workspace_id = :ws AND r.created_at > :start AND r.created_at < :end
        AND r.valid_from::timestamp AT TIME ZONE 'UTC' <= :start
    ORDER BY created_at DESC LIMIT :limit
""")

# Every row this read-only snapshot sees was committed before the transaction started.
_DATABASE_NOW = text("SELECT transaction_timestamp()")


def _value(value: object) -> str:
    if value is None:
        return "empty"
    rendered = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return rendered if len(rendered) <= 100 else rendered[:97] + "…"


def _delta(before: ReplaySnapshot, after: ReplaySnapshot, at: datetime) -> list[TimelineChange]:
    changes: list[TimelineChange] = []
    old_nodes = {node.id: node for node in before.nodes}
    new_nodes = {node.id: node for node in after.nodes}
    for node_id in sorted(old_nodes.keys() | new_nodes.keys()):
        old = old_nodes.get(node_id)
        new = new_nodes.get(node_id)
        node = new or old
        assert node is not None
        if old is None or new is None:
            changes.append(
                TimelineChange(
                    id=node_id,
                    at=at,
                    view_at=at if new else at - _START,
                    kind="node",
                    action="added" if new else "removed",
                    label=node.display_name,
                )
            )
            continue
        old_props = {
            "name": old.display_name,
            "groups": old.groups,
            **before.attributes.get(node_id, {}),
        }
        new_props = {
            "name": new.display_name,
            "groups": new.groups,
            **after.attributes.get(node_id, {}),
        }
        if old.is_draft != new.is_draft:
            old_props["status"] = "draft" if old.is_draft else "active"
            new_props["status"] = "draft" if new.is_draft else "active"
        details = [
            f"{key.replace('_', ' ')} changed from {_value(old_props.get(key))} "
            f"to {_value(new_props.get(key))}."
            for key in sorted(old_props.keys() | new_props.keys())
            if old_props.get(key) != new_props.get(key)
        ]
        if details:
            changes.append(
                TimelineChange(
                    id=node_id,
                    at=at,
                    view_at=at,
                    kind="node",
                    action="updated",
                    label=node.display_name,
                    detail=" ".join(details[:3]),
                )
            )

    old_edges = {edge.id: edge for edge in before.edges}
    new_edges = {edge.id: edge for edge in after.edges}
    for edge_id in sorted(old_edges.keys() | new_edges.keys()):
        old_edge = old_edges.get(edge_id)
        new_edge = new_edges.get(edge_id)
        if old_edge == new_edge:
            continue
        edge = new_edge or old_edge
        assert edge is not None
        nodes = new_nodes if new_edge else old_nodes
        label = (
            f"{nodes[edge.source_id].display_name} → {edge.label} → "
            f"{nodes[edge.target_id].display_name}"
        )
        changes.append(
            TimelineChange(
                id=edge_id,
                at=at,
                view_at=at if new_edge else at - _START,
                kind="relationship",
                action="updated" if old_edge and new_edge else "added" if new_edge else "removed",
                label=label,
            )
        )
    return changes


async def summarize_timeline_day(
    ctx: WorkspaceContext, day: date, *, now: datetime | None = None
) -> ChatTimeline:
    if ctx.workspace_id is None:
        raise NotFound()
    if day <= date.min or day >= date.max:
        raise ValidationFailed("Choose a valid timeline date.")
    midnight = datetime.combine(day, time.min, tzinfo=UTC)
    title = f"Changes on {day:%B} {day.day}, {day.year}"
    if midnight > (now or datetime.now(UTC)):
        return ChatTimeline(title=title, message="No recorded changes for that date yet.")
    end = midnight + timedelta(days=1)
    return await _bounded_timeline(
        ctx,
        ctx.workspace_id,
        midnight - _START,
        min(end, now) if now else end,
        title,
        since_login=False,
        until_database_now=now is None,
    )


async def _bounded_timeline(
    ctx: WorkspaceContext,
    ws: UUID,
    start: datetime | None,
    end: datetime,
    title: str,
    *,
    since_login: bool,
    until_database_now: bool = False,
) -> ChatTimeline:
    try:
        async with timeout(8):
            return await _read_timeline(
                ctx,
                ws,
                start,
                end,
                title,
                since_login=since_login,
                until_database_now=until_database_now,
            )
    except TimeoutError:
        raise AiUnavailable("The timeline took too long. Try a smaller range.") from None


def _recap(changes: list[TimelineChange]) -> str:
    added: set[tuple[str, UUID]] = set()
    removed: set[tuple[str, UUID]] = set()
    temporary: set[tuple[str, UUID]] = set()
    reappeared: set[tuple[str, UUID]] = set()
    for change in changes:
        key = (change.kind, change.id)
        if change.action == "removed":
            if key in added:
                temporary.add(key)
            removed.add(key)
        elif change.action == "added":
            if key in removed:
                reappeared.add(key)
            added.add(key)

    count = len(changes)
    lines = [f"I found {count} {'change' if count == 1 else 'changes'} in the visible graph."]
    if temporary:
        if len(temporary) == 1:
            lines.append("One item appeared and was later removed from view during this period.")
        else:
            lines.append(f"{len(temporary)} items appeared and were later removed from view.")
    if reappeared:
        if len(reappeared) == 1:
            lines.append("One item disappeared and later reappeared during this period.")
        else:
            lines.append(f"{len(reappeared)} items disappeared and later reappeared.")
    if (
        not temporary
        and not reappeared
        and (
            example := next((change for change in reversed(changes) if change.kind == "node"), None)
        )
    ):
        description = {
            "added": "appeared in the graph",
            "removed": "disappeared from view",
            "updated": "was updated",
            "recorded": "was recorded with an earlier start date",
        }[example.action]
        lines.append(f"{example.label} {description}.")
    return " ".join(lines)


async def _read_timeline(
    ctx: WorkspaceContext,
    ws: UUID,
    start: datetime | None,
    end: datetime,
    title: str,
    *,
    since_login: bool,
    until_database_now: bool = False,
) -> ChatTimeline:
    limit = 1 if start is None else _STEP_LIMIT
    anchor = end if start is None else start if since_login else start + _START
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        if until_database_now:
            # Recorded steps carry database time; the API host's clock may run behind it.
            database_now = (await session.execute(_DATABASE_NOW)).scalar_one()
            end = min(end, database_now)
        descending = await fetch_replay_moments(session, ws, start, end, limit + 1)
        moments = list(reversed(descending[:limit]))
        truncated = start is not None and len(descending) > limit
        changes: list[TimelineChange] = []
        if moments:
            anchor = moments[0] if start is None or truncated else anchor
            before = await fetch_replay_snapshot(session, ws, moments[0] - _START)
            for moment in moments:
                after = await fetch_replay_snapshot(session, ws, moment)
                if before.truncated or after.truncated:
                    truncated = True
                else:
                    changes.extend(_delta(before, after, moment))
                before = after
        if since_login:
            assert start is not None
            rows = (
                (
                    await session.execute(
                        _RECORDED,
                        {"ws": ws, "start": start, "end": end, "limit": _CHANGE_LIMIT + 1},
                    )
                )
                .mappings()
                .all()
            )
            seen = {(change.id, change.at) for change in changes}
            for row in rows[:_CHANGE_LIMIT]:
                if (row["id"], row["created_at"]) not in seen:
                    changes.append(
                        TimelineChange(
                            id=row["id"],
                            at=row["created_at"],
                            view_at=row["view_at"],
                            kind=row["kind"],
                            action="recorded",
                            label=row["label"],
                            detail=f"Backdated to {row['effective']}.",
                        )
                    )
            truncated = truncated or len(rows) > _CHANGE_LIMIT

    count = len(changes)
    changes.sort(key=lambda change: change.at)
    if count > _CHANGE_LIMIT:
        truncated = True
    if count:
        message = _recap(changes)
    elif truncated:
        message = "Some steps exceeded the snapshot limits."
    else:
        message = "I found no visible graph changes in this period."
    if since_login and start is not None:
        message += f" Previous sign-in was {start:%Y-%m-%d at %H:%M} UTC."
    return ChatTimeline(
        title=title,
        message=message,
        changes=changes[-_CHANGE_LIMIT:],
        previous_before=anchor,
        truncated=truncated,
    )
