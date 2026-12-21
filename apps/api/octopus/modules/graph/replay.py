"""Workspace-scoped replay of the graph using recorded revisions and business dates."""
# ruff: noqa: S608
# The composed SQL below contains only fixed relation and column names.

from datetime import UTC, date, datetime, time
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.queries import _STAKEHOLDER_LABELS, MAX_EDGES
from octopus.modules.graph.schemas import (
    GraphSecondaryValue,
    NeighbourhoodEdge,
    NeighbourhoodNode,
    StyledTypeRef,
)
from octopus.modules.graph.validity import Validity, to_columns
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound

NODE_LIMIT = 300
STEP_LIMIT = 500


class ReplayStep(BaseModel):
    at: datetime
    changes: int
    day: date
    daily_nodes: int
    daily_relationships: int
    daily_other: int


class ReplayTimeline(BaseModel):
    steps: list[ReplayStep]
    next_before: datetime | None


class ReplaySnapshot(BaseModel):
    nodes: list[NeighbourhoodNode]
    edges: list[NeighbourhoodEdge]
    attributes: dict[UUID, dict[str, Any]]
    truncated: bool


# The first version is available before its recording time only when an explicit business
# start establishes that the node/relationship existed then.
_REVISION_AT = """
    SELECT COALESCE(past.state, first.state) AS state,
           COALESCE(past.baseline, first.baseline) AS baseline, past.at IS NOT NULL AS recorded
    FROM (SELECT 1) lookup
    LEFT JOIN LATERAL (
        SELECT state, baseline, at FROM graph_revision
        WHERE workspace_id = :ws AND {column} = n.id AND at <= :at
        ORDER BY at DESC, revision DESC LIMIT 1
    ) past ON true
    LEFT JOIN LATERAL (
        SELECT state, baseline FROM graph_revision
        WHERE workspace_id = :ws AND {column} = n.id ORDER BY at, revision LIMIT 1
    ) first ON past.at IS NULL
"""

_NODES = text(
    """
    SELECT n.id, n.created_at, v.state, nt.id AS type_id, nt.key, nt.label, nt.color,
           nt.secondary_display_property_id, history.prior,
           CASE WHEN nt.is_event THEN n.event_channel_id END AS event_channel_id,
           nt.is_event AND n.is_important AS is_important
    FROM node n JOIN node_type nt ON (nt.workspace_id, nt.id) = (n.workspace_id, n.node_type_id)
    JOIN LATERAL ("""
    + _REVISION_AT.format(column="node_id")
    + """) v ON true
    LEFT JOIN LATERAL (
        SELECT h.prior FROM claim_history h WHERE v.baseline AND h.workspace_id = :ws
        AND h.node_id = n.id AND h.created_at > :at AND h.prior ? 'display_name'
        ORDER BY h.created_at, h.target_version, h.id LIMIT 1
    ) history ON true
    WHERE n.workspace_id = :ws
      AND (v.recorded OR v.state->>'starts_on' IS NOT NULL)
      AND COALESCE((v.state->>'starts_on')::date::timestamp AT TIME ZONE 'UTC', n.created_at) <= :at
      AND (v.state->>'lifecycle' = 'active' OR
          (v.baseline AND (v.state->>'archived_at')::timestamptz > :at))
    ORDER BY n.created_at, n.id LIMIT :limit
    """
)

_EDGES = text(
    """
    SELECT n.id, n.created_at, n.source_id, n.target_id, v.state, rt.key,
           rt.forward_label, rt.inverse_label, rt.is_symmetric, history.prior
    FROM relationship n JOIN relationship_type rt
        ON (rt.workspace_id, rt.id) = (n.workspace_id, n.relationship_type_id)
    JOIN LATERAL ("""
    + _REVISION_AT.format(column="relationship_id")
    + """) v ON true
    LEFT JOIN LATERAL (
        SELECT h.prior FROM claim_history h WHERE v.baseline AND h.workspace_id = :ws
        AND h.relationship_id = n.id AND h.created_at > :at AND h.prior ? 'validity'
        ORDER BY h.created_at, h.target_version, h.id LIMIT 1
    ) history ON true
    WHERE n.workspace_id = :ws
      AND n.source_id = ANY(CAST(:ids AS uuid[])) AND n.target_id = ANY(CAST(:ids AS uuid[]))
      AND (v.state->>'lifecycle' = 'active' OR
          (v.baseline AND (v.state->>'archived_at')::timestamptz > :at))
    ORDER BY n.created_at, n.id
    """
)

_PROPERTIES = text("""
    SELECT DISTINCT ON (p.node_id, p.property_def_id)
           p.node_id, p.property_def_id, d.key, p.value, p.value_state
    FROM property_value p JOIN property_def d
      ON (d.workspace_id, d.id) = (p.workspace_id, p.property_def_id)
    JOIN node n ON (n.workspace_id, n.id) = (p.workspace_id, p.node_id)
    WHERE p.workspace_id = :ws AND p.node_id = ANY(CAST(:ids AS uuid[]))
      AND (p.created_at <= :at OR p.created_at = n.created_at)
      AND (p.lifecycle = 'active' OR p.updated_at > :at)
      AND (NOT d.is_temporal OR (
        (p.valid_from IS NULL OR p.valid_from <= :day)
        AND (p.valid_to IS NULL OR p.valid_to >= :day)
      ))
    ORDER BY p.node_id, p.property_def_id, p.created_at DESC, p.id
""")

_OPPORTUNITIES = text("""
    SELECT DISTINCT ON (r.opportunity_id, r.subject_id) r.opportunity_id, r.subject_id, r.value
    FROM opportunity_revision r
    JOIN node n ON (n.workspace_id, n.id) = (r.workspace_id, r.opportunity_id)
    WHERE r.workspace_id = :ws AND r.opportunity_id = ANY(CAST(:ids AS uuid[]))
      AND r.subject_id = ANY(CAST(:ids AS uuid[]))
      AND (r.at <= :at OR r.at = n.created_at)
    ORDER BY r.opportunity_id, r.subject_id, r.at DESC, r.revision DESC
""")

_EVENTS_SQL = """
    WITH edge_boundaries AS (
        SELECT r.id, (revision.state->>'valid_from')::date AS begins,
               (revision.state->>'valid_to')::date AS ends,
               greatest(
                   COALESCE(source.starts_on::timestamp AT TIME ZONE 'UTC', source.created_at),
                   COALESCE(target.starts_on::timestamp AT TIME ZONE 'UTC', target.created_at)
               ) AS endpoints_start
        FROM graph_revision revision JOIN relationship r
            ON (r.workspace_id, r.id) = (revision.workspace_id, revision.relationship_id)
        JOIN node source ON (source.workspace_id, source.id) = (r.workspace_id, r.source_id)
        JOIN node target ON (target.workspace_id, target.id) = (r.workspace_id, r.target_id)
        WHERE revision.workspace_id = :ws
    ), events(at, kind, owner, field) AS (
        SELECT at, CASE WHEN node_id IS NOT NULL THEN 'node' ELSE 'relationship' END,
            COALESCE(node_id, relationship_id), NULL::uuid
          FROM graph_revision WHERE workspace_id = :ws
        UNION
        SELECT at, 'other', opportunity_id, subject_id
          FROM opportunity_revision WHERE workspace_id = :ws
        UNION
        SELECT (state->>'starts_on')::date::timestamp AT TIME ZONE 'UTC', 'node', node_id, NULL
          FROM graph_revision WHERE workspace_id = :ws AND state->>'starts_on' IS NOT NULL
        UNION
        SELECT begins::timestamp AT TIME ZONE 'UTC', 'relationship', id, NULL
          FROM edge_boundaries
          WHERE begins::timestamp AT TIME ZONE 'UTC' >= endpoints_start
        UNION
        SELECT (ends + 1)::timestamp AT TIME ZONE 'UTC', 'relationship', id, NULL
          FROM edge_boundaries
          WHERE ends < DATE '9999-12-31'
            AND (ends + 1)::timestamp AT TIME ZONE 'UTC' > endpoints_start
        UNION
        SELECT (state->>'archived_at')::timestamptz,
           CASE WHEN node_id IS NOT NULL THEN 'node' ELSE 'relationship' END,
           COALESCE(node_id, relationship_id), NULL
          FROM graph_revision WHERE workspace_id = :ws AND baseline
          AND state->>'archived_at' IS NOT NULL
        UNION
        SELECT created_at, CASE WHEN node_id IS NOT NULL THEN 'node' ELSE 'relationship' END,
           COALESCE(node_id, relationship_id), NULL FROM claim_history WHERE workspace_id = :ws
          AND (prior ? 'display_name' OR prior ? 'validity')
          AND COALESCE(node_id, relationship_id) IS NOT NULL
        UNION
        SELECT created_at, 'other', node_id, property_def_id
          FROM property_value WHERE workspace_id = :ws
        UNION
        SELECT updated_at, 'other', node_id, property_def_id
          FROM property_value WHERE workspace_id = :ws AND lifecycle <> 'active'
        UNION
        SELECT valid_from::timestamp AT TIME ZONE 'UTC', 'other', node_id, property_def_id
          FROM property_value WHERE workspace_id = :ws AND valid_from IS NOT NULL
        UNION
        SELECT (valid_to + 1)::timestamp AT TIME ZONE 'UTC', 'other', node_id, property_def_id
          FROM property_value WHERE workspace_id = :ws AND valid_to < DATE '9999-12-31'
    )
"""

_TIMELINE = text(
    _EVENTS_SQL
    + """
    , moments AS (
        SELECT at, (at AT TIME ZONE 'UTC')::date AS day, count(*) AS changes,
            count(*) FILTER (WHERE kind = 'node') AS nodes,
            count(*) FILTER (WHERE kind = 'relationship') AS relationships,
            count(*) FILTER (WHERE kind = 'other') AS other
        FROM events GROUP BY at
    ), daily AS (
        SELECT at, day, changes, sum(nodes) OVER (PARTITION BY day) AS daily_nodes,
            sum(relationships) OVER (PARTITION BY day) AS daily_relationships,
            sum(other) OVER (PARTITION BY day) AS daily_other FROM moments
    )
    SELECT * FROM daily WHERE CAST(:before AS timestamptz) IS NULL OR at < :before
    ORDER BY at DESC LIMIT :limit
"""
)


_REPLAY_MOMENTS = text(
    _EVENTS_SQL
    + """
    SELECT DISTINCT at FROM events
    WHERE (CAST(:start AS timestamptz) IS NULL OR at > :start) AND at < :end
    ORDER BY at DESC LIMIT :limit
"""
)


async def fetch_replay_moments(
    session: AsyncSession, ws: UUID, start: datetime | None, end: datetime, limit: int
) -> list[datetime]:
    rows = await session.execute(
        _REPLAY_MOMENTS, {"ws": ws, "start": start, "end": end, "limit": limit}
    )
    return list(rows.scalars())


def _utc(at: datetime) -> datetime:
    return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)


async def get_replay_timeline(ctx: WorkspaceContext, before: datetime | None) -> ReplayTimeline:
    if ctx.workspace_id is None:
        raise NotFound()
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        rows = (
            (
                await session.execute(
                    _TIMELINE,
                    {
                        "ws": ctx.workspace_id,
                        "before": _utc(before) if before else None,
                        "limit": STEP_LIMIT + 1,
                    },
                )
            )
            .mappings()
            .all()
        )
    steps = [ReplayStep.model_validate(row) for row in rows[:STEP_LIMIT]]
    return ReplayTimeline(steps=steps, next_before=steps[-1].at if len(rows) > STEP_LIMIT else None)


def _edge_in_view(row: Any, at: datetime) -> bool:
    prior = row["prior"]
    if prior:
        validity = to_columns(Validity.model_validate(prior["validity"]))
        start, end = validity.valid_from, validity.valid_to
    else:
        state = row["state"]
        start = date.fromisoformat(state["valid_from"]) if state["valid_from"] else None
        end = date.fromisoformat(state["valid_to"]) if state["valid_to"] else None
    begins = datetime.combine(start, time.min, tzinfo=UTC) if start else row["created_at"]
    return begins <= at and (end is None or at.date() <= end)


async def get_replay_snapshot(ctx: WorkspaceContext, at: datetime) -> ReplaySnapshot:
    if ctx.workspace_id is None:
        raise NotFound()
    async with workspace_session(ctx.workspace_id, ctx.user_id, stable_snapshot=True) as session:
        return await fetch_replay_snapshot(session, ctx.workspace_id, at)


async def fetch_replay_snapshot(session: AsyncSession, ws: UUID, at: datetime) -> ReplaySnapshot:
    at = _utc(at)
    params = {"ws": ws, "at": at, "day": at.date(), "limit": NODE_LIMIT + 1}
    rows = (await session.execute(_NODES, params)).mappings().all()
    params["ids"] = [row["id"] for row in rows[:NODE_LIMIT]]
    edges = (await session.execute(_EDGES, params)).mappings().all()
    values = (await session.execute(_PROPERTIES, params)).mappings().all()
    opportunity_states = (await session.execute(_OPPORTUNITIES, params)).all()

    attributes: dict[UUID, dict[str, Any]] = {}
    secondary: dict[tuple[UUID, UUID], Any] = {}
    for prop in values:
        value = prop["value"] if prop["value_state"] == "value" else None
        attributes.setdefault(prop["node_id"], {})[prop["key"]] = value
        if value is not None:
            secondary[prop["node_id"], prop["property_def_id"]] = value

    nodes: list[NeighbourhoodNode] = []
    for row in rows[:NODE_LIMIT]:
        state = row["state"]
        property_id = row["secondary_display_property_id"]
        value = secondary.get((row["id"], property_id))
        nodes.append(
            NeighbourhoodNode(
                id=row["id"],
                display_name=(row["prior"] or state)["display_name"],
                groups=state["groups"],
                type=StyledTypeRef(
                    id=row["type_id"], key=row["key"], label=row["label"], color=row["color"]
                ),
                is_draft=state["is_draft"],
                # The current channel: channels are not recorded per revision.
                event_channel_id=row["event_channel_id"],
                is_important=bool(row["is_important"]),
                secondary_display=GraphSecondaryValue(property_id=property_id, value=value)
                if value is not None
                else None,
                depth=0,
                expandable=False,
            )
        )

    stakeholder_edges: list[NeighbourhoodEdge] = []
    for source, target, value in opportunity_states:
        if source == target:
            attributes.setdefault(source, {}).update(
                {key: note for key, note in value.items() if note}
            )
            continue
        for role in value:
            if role in ("champion", "economic_buyer"):
                label, inverse = _STAKEHOLDER_LABELS[role]
                stakeholder_edges.append(
                    NeighbourhoodEdge(
                        id=uuid5(
                            NAMESPACE_URL,
                            f"octopus:stakeholder:{ws}:{source}:{target}:{role}",
                        ),
                        source_id=source,
                        target_id=target,
                        type_key=f"medpicc:{role}",
                        label=label,
                        inverse_label=inverse,
                        is_symmetric=False,
                        stakeholder_role=role,
                    )
                )

    relationships = [
        NeighbourhoodEdge(
            id=row["id"],
            source_id=row["source_id"],
            target_id=row["target_id"],
            type_key=row["key"],
            label=row["forward_label"],
            inverse_label=row["inverse_label"],
            is_symmetric=row["is_symmetric"],
        )
        for row in edges
        if _edge_in_view(row, at)
    ]
    visible_edges = [*stakeholder_edges, *relationships]
    return ReplaySnapshot(
        nodes=nodes,
        edges=visible_edges[:MAX_EDGES],
        attributes=attributes,
        truncated=len(rows) > NODE_LIMIT or len(visible_edges) > MAX_EDGES,
    )
