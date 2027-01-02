"""Graph read side. Every query filters by workspace explicitly; RLS is the backstop."""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
from collections.abc import Sequence
from datetime import date
from typing import Any, cast
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import TypeAdapter
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.claims import ClaimRef, claim_outs
from octopus.modules.graph.evidence import node_evidence
from octopus.modules.graph.opportunities import require_opportunity
from octopus.modules.graph.schemas import (
    IMPACT_RELATIONSHIP_LIMIT,
    MAX_ALIASES,
    Alias,
    ClaimOut,
    ClaimType,
    CollapseRef,
    DisplayName,
    DuplicateCandidate,
    DuplicateCandidates,
    EndpointRef,
    EventParticipant,
    GraphEdges,
    GraphPath,
    GraphPaths,
    GraphSecondaryValue,
    LinkedEvent,
    LinkedEvents,
    MedpiccAssignment,
    MilestoneRef,
    Neighbourhood,
    NeighbourhoodEdge,
    NeighbourhoodNode,
    NodeImpact,
    NodeOut,
    NodePage,
    NodeRelationshipOut,
    NodeSummary,
    Origin,
    OtherNodeRef,
    ParticipantOut,
    PropertyValueOut,
    RelationshipOut,
    RelationshipTypeKey,
    RelationshipTypeRef,
    StyledTypeRef,
    TypeRef,
    UserRef,
    Verification,
)
from octopus.modules.graph.validity import (
    ENDED_SQL,
    VALIDITY_COLUMNS_SQL,
    VALIDITY_FIELDS,
    as_of_certainty,
    cols_of,
    from_columns,
)
from octopus.platform.db import workspace_session
from octopus.platform.errors import DomainError, NotFound, ValidationFailed
from octopus.platform.text import has_invalid_characters

MAX_QUERY_LENGTH = 200


def encode_cursor(sort_key: str, node_id: UUID) -> str:
    raw = json.dumps({"n": sort_key, "i": str(node_id)}, separators=(",", ":"))
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[str, UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        data = cast("dict[str, Any]", json.loads(base64.b64decode(padded, altchars=b"-_")))
        if set(data) != {"n", "i"}:
            raise ValueError
        name, ident = data["n"], data["i"]
        if not isinstance(name, str) or not isinstance(ident, str) or len(name) > 300:
            raise ValueError
        if has_invalid_characters(name):
            raise ValueError
        return name, UUID(ident)
    except (ValueError, TypeError, AttributeError, binascii.Error):
        raise ValidationFailed("Invalid cursor") from None


def escape_like(q: str) -> str:
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _summary(row: Any, claim: ClaimOut) -> NodeSummary:
    return NodeSummary(
        id=row["id"],
        type=TypeRef(id=row["type_id"], key=row["type_key"], label=row["type_label"]),
        display_name=row["display_name"],
        groups=row["groups"],
        power_interest=row["power_interest"],
        event_status=row["event_status"],
        is_important=row["is_important"],
        event_channel_id=row["event_channel_id"],
        milestone_status=row["milestone_status"],
        starts_on=row["starts_on"],
        is_draft=row["is_draft"],
        saved_as_draft=row["saved_as_draft"],
        lifecycle=row["lifecycle"],
        updated_at=row["updated_at"],
        version=row["version"],
        claim=claim,
    )


# Claim dimensions come from claim_outs (the only ClaimOut builder).
_NODE_COLS = (
    "n.id, n.display_name, n.is_draft, n.saved_as_draft, n.lifecycle, n.updated_at, n.version, "
    "n.created_at, n.groups, n.starts_on, "
    "CASE WHEN nt.has_power_interest THEN n.power_interest END AS power_interest, "
    "CASE WHEN nt.is_event THEN coalesce(n.event_status, 'planned') END AS event_status, "
    "nt.is_event AND n.is_important AS is_important, "
    "CASE WHEN nt.is_event THEN n.event_channel_id END AS event_channel_id, "
    "CASE WHEN nt.is_milestone THEN coalesce(n.milestone_status, 'not_started') END "
    "AS milestone_status, n.milestone_status_changed_at, n.milestone_status_changed_by, "
    "nt.id AS type_id, nt.key AS type_key, nt.label AS type_label"
)


# Active, non-deprecated property values of the given nodes (one query for a node or a page).
_ACTIVE_VALUES_SQL = text(
    "SELECT pv.node_id, pv.id, pv.value_state, pv.value, pv.version, pv.conformance, "  # noqa: S608
    "pd.key, pd.datatype, pd.options, pd.is_temporal, "
    + "".join(f"pv.{f}, " for f in VALIDITY_FIELDS)
    +
    # user_ref: is the stored user still a member of *this* workspace?
    "(pd.datatype = 'user_ref' AND pv.value_state = 'value' AND NOT EXISTS ("
    "SELECT 1 FROM membership m WHERE m.workspace_id = pv.workspace_id "
    "AND m.user_id::text = pv.value #>> '{}')) AS former_member "
    "FROM property_value pv "
    "JOIN property_def pd ON pd.workspace_id = pv.workspace_id "
    "AND pd.id = pv.property_def_id "
    "WHERE pv.workspace_id = :ws AND pv.node_id = ANY(CAST(:ids AS uuid[])) "
    "AND pv.lifecycle = 'active' AND pd.deprecated_at IS NULL "
    # The type's property order (Node types page), so every reader sees the same order.
    "ORDER BY pd.display_order ASC NULLS LAST, pd.key"
)


async def fetch_node(session: AsyncSession, workspace_id: UUID, node_id: UUID) -> NodeOut:
    row = (
        (
            await session.execute(
                text(
                    f"SELECT {_NODE_COLS} FROM node n "  # noqa: S608 - fixed literals
                    "JOIN node_type nt ON nt.workspace_id = n.workspace_id "
                    "AND nt.id = n.node_type_id "
                    "WHERE n.workspace_id = :ws AND n.id = :id"
                ),
                {"ws": workspace_id, "id": node_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    values = (
        (
            await session.execute(
                _ACTIVE_VALUES_SQL,
                {"ws": workspace_id, "ids": [node_id]},
            )
        )
        .mappings()
        .all()
    )
    claims = await claim_outs(
        session,
        workspace_id,
        [ClaimRef(kind="node", id=node_id), *(_value_ref(v) for v in values)],
    )
    props = {v["key"]: _property_out(v, claims) for v in values}
    required = (
        await session.execute(
            text(
                "SELECT key FROM property_def WHERE workspace_id = :ws AND node_type_id = :nt "
                "AND required_for_complete AND deprecated_at IS NULL "
                "ORDER BY display_order ASC NULLS LAST, key"
            ),
            {"ws": workspace_id, "nt": row["type_id"]},
        )
    ).scalars()
    aliases = (
        await session.execute(
            text(
                "SELECT alias FROM node_alias WHERE workspace_id = :ws AND node_id = :id "
                "ORDER BY lower(alias), id"
            ),
            {"ws": workspace_id, "id": node_id},
        )
    ).scalars()
    participants, missing = await _participants(session, workspace_id, node_id, row["type_id"])
    summary = _summary(row, claims[ClaimRef(kind="node", id=node_id)])
    changed_by = None
    open_deps: list[MilestoneRef] = []
    if row["milestone_status"] is not None:
        changed_by = await _user_ref(session, row["milestone_status_changed_by"])
        open_deps = await open_dependencies(session, workspace_id, node_id)
    return NodeOut(
        milestone_status_changed_at=row["milestone_status_changed_at"],
        milestone_status_changed_by=changed_by,
        open_dependencies=open_deps,
        **summary.model_dump(exclude={"properties", "claim"}),
        aliases=list(aliases),
        participants=participants,
        missing_participants=missing,
        claim=summary.claim,
        properties=props,
        missing_required=[k for k in required if k not in props],
        created_at=row["created_at"],
    )


async def _user_ref(session: AsyncSession, user_id: UUID | None) -> UserRef | None:
    if user_id is None:
        return None
    name = (
        await session.execute(
            text("SELECT display_name FROM user_account WHERE id = :id"), {"id": user_id}
        )
    ).scalar_one_or_none()
    return None if name is None else UserRef(id=user_id, display_name=name)


# Milestones a milestone depends on: active links of an acyclic type from it to milestone nodes.
_DEPENDENCIES_SQL = text(
    f"""
    SELECT m.id, m.display_name,
           coalesce(m.milestone_status, 'not_started') AS milestone_status
    FROM relationship r
    JOIN relationship_type rt ON rt.workspace_id = r.workspace_id
        AND rt.id = r.relationship_type_id AND rt.is_acyclic
    JOIN node m ON m.workspace_id = r.workspace_id AND m.id = r.target_id
        AND m.lifecycle = 'active'
    JOIN node_type mt ON mt.workspace_id = m.workspace_id AND mt.id = m.node_type_id
        AND mt.is_milestone
    WHERE r.workspace_id = :ws AND r.source_id = ANY(:ids) AND r.lifecycle = 'active'
      AND NOT {ENDED_SQL} AND r.source_id <> r.target_id
    ORDER BY lower(m.display_name), m.id
    """  # noqa: S608 - fixed fragments only
)


async def open_dependencies(session: AsyncSession, ws: UUID, node_id: UUID) -> list[MilestoneRef]:
    """Milestones ``node_id`` depends on that are not achieved yet (the "achieved" warning)."""
    rows = (await session.execute(_DEPENDENCIES_SQL, {"ws": ws, "ids": [node_id]})).mappings()
    return [MilestoneRef(**r) for r in rows if r["milestone_status"] != "achieved"]


# Association participants (plan M1.4 decision 10): every role of the node's type with its
# active participant relationships (ended ones included); a required role with none is missing.
# One query, at read time, so the flag cannot go stale.
_PARTICIPANTS_SQL = text(
    "SELECT d.role_key, d.label, d.required, r.id AS rel_id, o.id AS o_id, "
    "o.display_name AS o_name, ot.id AS ot_id, ot.key AS ot_key, ot.label AS ot_label, "
    "ot.color AS ot_color FROM association_participant_def d "
    "LEFT JOIN relationship r ON r.workspace_id = d.workspace_id AND r.source_id = :id "
    "AND r.relationship_type_id = d.relationship_type_id AND r.lifecycle = 'active' "
    "LEFT JOIN node o ON o.workspace_id = r.workspace_id AND o.id = r.target_id "
    "LEFT JOIN node_type ot ON ot.workspace_id = o.workspace_id AND ot.id = o.node_type_id "
    "WHERE d.workspace_id = :ws AND d.node_type_id = :nt "
    "ORDER BY d.created_at, d.id, lower(o.display_name), r.id"
)


async def _participants(
    session: AsyncSession, workspace_id: UUID, node_id: UUID, node_type_id: UUID
) -> tuple[list[ParticipantOut], list[str]]:
    rows = (
        (
            await session.execute(
                _PARTICIPANTS_SQL, {"ws": workspace_id, "id": node_id, "nt": node_type_id}
            )
        )
        .mappings()
        .all()
    )
    participants = [
        ParticipantOut(
            role_key=r["role_key"],
            label=r["label"],
            node=OtherNodeRef(
                id=r["o_id"],
                display_name=r["o_name"],
                type=StyledTypeRef(
                    id=r["ot_id"], key=r["ot_key"], label=r["ot_label"], color=r["ot_color"]
                ),
            ),
            relationship_id=r["rel_id"],
        )
        for r in rows
        if r["rel_id"] is not None
    ]
    missing = [r["role_key"] for r in rows if r["required"] and r["rel_id"] is None]
    return participants, missing


def _value_ref(v: Any) -> ClaimRef:
    return ClaimRef(kind="property_value", id=v["id"])


def _property_out(v: Any, claims: dict[ClaimRef, ClaimOut]) -> PropertyValueOut:
    deprecated: bool | None = None
    if v["value_state"] == "value" and v["datatype"] in ("single_select", "multi_select"):
        used = [v["value"]] if v["datatype"] == "single_select" else list(v["value"])
        options = cast("list[dict[str, Any]]", v["options"] or [])
        gone = {str(o["key"]) for o in options if o.get("deprecated")}
        deprecated = True if any(k in gone for k in used) else None
    return PropertyValueOut(
        id=v["id"],
        state=v["value_state"],
        value=v["value"] if v["value_state"] == "value" else None,
        version=v["version"],
        conformance=v["conformance"],
        deprecated_option=deprecated,
        former_member=True if v["former_member"] else None,
        validity=from_columns(v) if v["is_temporal"] else None,
        claim=claims[_value_ref(v)],
    )


async def get_node(
    ctx: WorkspaceContext, node_id: UUID, *, stable_snapshot: bool = False
) -> NodeOut:
    async with workspace_session(
        ctx.workspace_id, ctx.user_id, stable_snapshot=stable_snapshot
    ) as s:
        assert ctx.workspace_id is not None
        return await fetch_node(s, ctx.workspace_id, node_id)


async def count_nodes(ctx: WorkspaceContext, *, type_key: str) -> int:
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await session.execute(text(TIMEOUT_SQL))
        count = await session.execute(
            text(
                "SELECT count(*) FROM node n "
                "JOIN node_type nt ON nt.workspace_id = n.workspace_id "
                "AND nt.id = n.node_type_id "
                "WHERE n.workspace_id = :ws AND nt.key = :type "
                "AND n.lifecycle = 'active'"
            ),
            {"ws": ws, "type": type_key},
        )
        return int(count.scalar_one())


async def list_nodes(
    ctx: WorkspaceContext,
    *,
    type_key: str | None,
    q: str | None,
    include_archived: bool,
    limit: int,
    cursor: str | None,
    with_properties: bool = False,
    exclude_opportunities: bool = False,
    exclude_built_in: bool = False,
    match_exact: bool = False,
    stable_snapshot: bool = False,
    claim_type: ClaimType | None = None,
    verification: Verification | None = None,
    origin: Origin | None = None,
) -> NodePage:
    """One page of node summaries. ``with_properties`` (only with ``type_key``) adds each item's
    active property values, loaded for the whole page in one query (the type table view).
    ``claim_type``, ``verification`` and ``origin`` are AND-ed
    filters on the node's own claim (plan M1.6 decision 11)."""
    if with_properties and type_key is None:
        raise ValidationFailed(
            errors=[
                {
                    "loc": ["query", "with_properties"],
                    "code": "type_required",
                    "msg": "Properties can only be listed for one node type.",
                }
            ]
        )
    after = decode_cursor(cursor) if cursor else None
    if q is not None and len(q) > MAX_QUERY_LENGTH:
        raise ValidationFailed("Search text is too long")
    pattern = f"%{escape_like(q)}%" if q else None
    async with workspace_session(
        ctx.workspace_id, ctx.user_id, stable_snapshot=stable_snapshot
    ) as s:
        assert ctx.workspace_id is not None
        rows = (
            (
                await s.execute(
                    text(
                        f"SELECT {_NODE_COLS}, lower(n.display_name) AS sort_key "  # noqa: S608
                        "FROM node n JOIN node_type nt ON nt.workspace_id = n.workspace_id "
                        "AND nt.id = n.node_type_id WHERE n.workspace_id = :ws "
                        "AND (CAST(:type AS text) IS NULL OR nt.key = CAST(:type AS text)) "
                        "AND (NOT :exclude_opportunities OR nt.key <> 'opportunity') "
                        "AND (NOT :exclude_built_in OR NOT (nt.is_event OR nt.is_milestone)) "
                        "AND (:inc OR n.lifecycle <> 'archived') "
                        "AND (CAST(:ct AS claim_type) IS NULL "
                        "OR n.claim_type = CAST(:ct AS claim_type)) "
                        "AND (CAST(:ver AS claim_verification) IS NULL "
                        "OR n.verification = CAST(:ver AS claim_verification)) "
                        "AND (CAST(:org AS claim_origin) IS NULL "
                        "OR n.origin = CAST(:org AS claim_origin)) "
                        "AND (CAST(:pat AS text) IS NULL "
                        "OR CASE WHEN :exact THEN octopus_name_key(n.display_name) = "
                        "octopus_name_key(CAST(:q AS text)) "
                        "ELSE n.display_name ILIKE CAST(:pat AS text) ESCAPE '\\' END "
                        "OR EXISTS (SELECT 1 FROM node_alias a "
                        "WHERE a.workspace_id = n.workspace_id AND a.node_id = n.id "
                        "AND CASE WHEN :exact THEN octopus_name_key(a.alias) = "
                        "octopus_name_key(CAST(:q AS text)) "
                        "ELSE a.alias ILIKE CAST(:pat AS text) ESCAPE '\\' END) "
                        "OR (NOT :exact AND nt.has_notes AND EXISTS (SELECT 1 FROM node_note nn "
                        "WHERE nn.workspace_id = n.workspace_id AND nn.node_id = n.id "
                        "AND nn.lifecycle = 'active' "
                        "AND nn.body ILIKE CAST(:pat AS text) ESCAPE '\\'))) "
                        "AND (CAST(:cn AS text) IS NULL "
                        "OR (lower(n.display_name), n.id) > "
                        "(CAST(:cn AS text), CAST(:ci AS uuid))) "
                        "ORDER BY lower(n.display_name), n.id LIMIT :lim"
                    ),
                    {
                        "ws": ctx.workspace_id,
                        "type": type_key,
                        "inc": include_archived,
                        "exclude_opportunities": exclude_opportunities,
                        "exclude_built_in": exclude_built_in,
                        "ct": claim_type,
                        "ver": verification,
                        "org": origin,
                        "pat": pattern,
                        "q": q,
                        "exact": match_exact,
                        "cn": after[0] if after else None,
                        "ci": after[1] if after else None,
                        "lim": limit + 1,
                    },
                )
            )
            .mappings()
            .all()
        )
        page = rows[:limit]
        props: dict[UUID, dict[str, PropertyValueOut]] = {r["id"]: {} for r in page}
        values: Sequence[Any] = []
        if with_properties and page:
            values = (
                (await s.execute(_ACTIVE_VALUES_SQL, {"ws": ctx.workspace_id, "ids": list(props)}))
                .mappings()
                .all()
            )
        claims = await claim_outs(
            s,
            ctx.workspace_id,
            [
                *(ClaimRef(kind="node", id=r["id"]) for r in page),
                *(_value_ref(v) for v in values),
            ],
        )
        for v in values:
            props[v["node_id"]][v["key"]] = _property_out(v, claims)
    more = len(rows) > limit
    items = [_summary(r, claims[ClaimRef(kind="node", id=r["id"])]) for r in page]
    if with_properties:
        items = [i.model_copy(update={"properties": props[i.id]}) for i in items]
    return NodePage(
        items=items,
        next_cursor=encode_cursor(page[-1]["sort_key"], page[-1]["id"]) if more else None,
    )


# --- Possible duplicates (G11) -------------------------------------------------------------

DUPLICATE_LIMIT = 10

# Name keys come from octopus_name_key only (plan M1.3 decision 4). A node matching on both its
# name and an alias is reported once, preferring the display-name match.
_DUPLICATES_SQL = text(
    "WITH t AS (SELECT DISTINCT octopus_name_key(x) AS k "
    "FROM unnest(CAST(:terms AS text[])) AS x), "
    "m AS ("
    "SELECT n.id, 'display_name' AS matched_on, n.display_name AS matched_term, 0 AS pref "
    "FROM node n JOIN t ON octopus_name_key(n.display_name) = t.k "
    "WHERE n.workspace_id = :ws AND n.node_type_id = :nt AND n.lifecycle = 'active' "
    "UNION ALL "
    "SELECT n.id, 'alias', a.alias, 1 FROM node_alias a "
    "JOIN t ON octopus_name_key(a.alias) = t.k "
    "JOIN node n ON n.workspace_id = a.workspace_id AND n.id = a.node_id "
    "WHERE a.workspace_id = :ws AND n.node_type_id = :nt AND n.lifecycle = 'active'), "
    "best AS (SELECT DISTINCT ON (id) id, matched_on, matched_term FROM m "
    "ORDER BY id, pref, lower(matched_term)) "
    "SELECT n.id, n.display_name, nt.id AS type_id, nt.key AS type_key, "
    "nt.label AS type_label, b.matched_on, b.matched_term "
    "FROM best b JOIN node n ON n.workspace_id = :ws AND n.id = b.id "
    "JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
    "ORDER BY lower(n.display_name), n.id LIMIT :lim"
)


async def find_possible_duplicates(
    session: AsyncSession,
    ws: UUID,
    node_type_id: UUID,
    terms: Sequence[str],
    *,
    limit: int = DUPLICATE_LIMIT,
) -> list[DuplicateCandidate]:
    """Active nodes of ``node_type_id`` whose display name or an alias has the same name key as
    one of ``terms``. One query; scoped to ``ws`` explicitly (RLS is the backstop).

    Shared by ``graph.create_node`` and the read endpoint, and meant for a later AI "search
    before create" tool: callers validate ``terms`` themselves. An empty result means "no match
    found", never "unique"."""
    wanted = [t for t in terms if t.strip()]
    if not wanted:
        return []
    rows = (
        (
            await session.execute(
                _DUPLICATES_SQL, {"ws": ws, "nt": node_type_id, "terms": wanted, "lim": limit}
            )
        )
        .mappings()
        .all()
    )
    return [
        DuplicateCandidate(
            id=r["id"],
            display_name=r["display_name"],
            type=TypeRef(id=r["type_id"], key=r["type_key"], label=r["type_label"]),
            matched_on=r["matched_on"],
            matched_term=r["matched_term"],
        )
        for r in rows
    ]


_NAME: TypeAdapter[str] = TypeAdapter(DisplayName)
_ALIAS: TypeAdapter[str] = TypeAdapter(Alias)


def _query_error(loc: list[str | int], exc: PydanticValidationError) -> dict[str, Any]:
    kind = exc.errors()[0]["type"]
    code = {
        "string_too_short": "too_short",
        "string_too_long": "too_long",
        "invalid_characters": "invalid_characters",
    }.get(kind, "invalid_value")
    return {"loc": loc, "code": code}


async def possible_duplicates(
    ctx: WorkspaceContext, type_key: str, name: str, aliases: list[str]
) -> DuplicateCandidates:
    """Read query behind ``GET …/nodes/possible-duplicates``: validates the candidate name and
    aliases with the create rules, resolves the type, then runs ``find_possible_duplicates``."""
    errors: list[dict[str, Any]] = []
    terms: list[str] = []
    try:
        terms.append(_NAME.validate_python(name))
    except PydanticValidationError as exc:
        errors.append(_query_error(["query", "name"], exc))
    if len(aliases) > MAX_ALIASES:
        errors.append({"loc": ["query", "alias"], "code": "too_many_items"})
    else:
        for i, alias in enumerate(aliases):
            try:
                terms.append(_ALIAS.validate_python(alias))
            except PydanticValidationError as exc:
                errors.append(_query_error(["query", "alias", i], exc))
    if errors:
        raise ValidationFailed(errors=errors)
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        type_id = (
            await s.execute(
                text("SELECT id FROM node_type WHERE workspace_id = :ws AND key = :k"),
                {"ws": ctx.workspace_id, "k": type_key},
            )
        ).scalar_one_or_none()
        if type_id is None:  # unknown is not zero: never an empty "no duplicates" answer
            raise ValidationFailed(
                "Unknown node type",
                code="unknown_node_type",
                errors=[{"loc": ["query", "type"], "code": "unknown_node_type"}],
            )
        return DuplicateCandidates(
            items=await find_possible_duplicates(s, ctx.workspace_id, type_id, terms)
        )


# --- Relationships -------------------------------------------------------------------------

TIMEOUT_SQL = "SET LOCAL statement_timeout = '2s'"


class TraversalTimeout(DomainError):
    type_ = "traversal_timeout"
    status = 503
    title = "Traversal too expensive"


# The relationship's context node (LEFT JOIN, alias c/ct) and its possible duplicates (plan M1.4
# decisions 7 and 8): other active rows of the same type, endpoints and context whose validity
# overlaps, for types whose policy is not ``allow``. Requires the aliases ``r`` and ``rt``.
_CONTEXT_COLS = (
    "c.id AS c_id, c.display_name AS c_name, c.lifecycle AS c_lifecycle, ct.id AS ct_id, "
    "ct.key AS ct_key, ct.label AS ct_label, ct.color AS ct_color, "
    "CASE WHEN r.lifecycle = 'active' AND rt.duplicate_policy <> 'allow' THEN ARRAY("
    "SELECT d.id FROM relationship d WHERE d.workspace_id = r.workspace_id "
    "AND d.relationship_type_id = r.relationship_type_id AND d.source_id = r.source_id "
    "AND d.target_id = r.target_id AND d.context_node_id IS NOT DISTINCT FROM r.context_node_id "
    "AND d.lifecycle = 'active' AND d.id <> r.id AND d.validity && r.validity "
    "ORDER BY d.id LIMIT 10) ELSE CAST(ARRAY[] AS uuid[]) END AS dup_ids"
)
_CONTEXT_JOIN = (
    "LEFT JOIN node c ON c.workspace_id = r.workspace_id AND c.id = r.context_node_id "
    "LEFT JOIN node_type ct ON ct.workspace_id = c.workspace_id AND ct.id = c.node_type_id "
)


def _context_ref(row: Any) -> OtherNodeRef | None:
    if row["c_id"] is None:
        return None
    return OtherNodeRef(
        id=row["c_id"],
        display_name=row["c_name"],
        type=StyledTypeRef(
            id=row["ct_id"], key=row["ct_key"], label=row["ct_label"], color=row["ct_color"]
        ),
        archived=True if row["c_lifecycle"] == "archived" else None,
    )


async def fetch_relationship(
    session: AsyncSession, workspace_id: UUID, relationship_id: UUID
) -> RelationshipOut:
    row = (
        (
            await session.execute(
                text(
                    "SELECT r.id, r.source_id, r.target_id, r.lifecycle, r.version, "  # noqa: S608
                    "r.created_at, r.updated_at, "
                    f"{VALIDITY_COLUMNS_SQL}, {ENDED_SQL} AS ended, "
                    "rt.id AS rt_id, rt.key AS rt_key, rt.label AS rt_label, "
                    "rt.is_symmetric, rt.forward_label, rt.inverse_label, "
                    "s.display_name AS s_name, st.key AS s_type, "
                    f"t.display_name AS t_name, tt.key AS t_type, {_CONTEXT_COLS} "
                    "FROM relationship r "
                    "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
                    "AND rt.id = r.relationship_type_id "
                    "JOIN node s ON s.workspace_id = r.workspace_id AND s.id = r.source_id "
                    "JOIN node_type st ON st.workspace_id = s.workspace_id "
                    "AND st.id = s.node_type_id "
                    "JOIN node t ON t.workspace_id = r.workspace_id AND t.id = r.target_id "
                    "JOIN node_type tt ON tt.workspace_id = t.workspace_id "
                    f"AND tt.id = t.node_type_id {_CONTEXT_JOIN}"
                    "WHERE r.workspace_id = :ws AND r.id = :id"
                ),
                {"ws": workspace_id, "id": relationship_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    ref = ClaimRef(kind="relationship", id=relationship_id)
    claims = await claim_outs(session, workspace_id, [ref])
    return RelationshipOut(
        id=row["id"],
        type=RelationshipTypeRef(
            id=row["rt_id"],
            key=row["rt_key"],
            label=row["rt_label"],
            is_symmetric=row["is_symmetric"],
        ),
        source=EndpointRef(id=row["source_id"], display_name=row["s_name"], type_key=row["s_type"]),
        target=EndpointRef(id=row["target_id"], display_name=row["t_name"], type_key=row["t_type"]),
        label_from_source=row["forward_label"],
        label_from_target=row["inverse_label"],
        lifecycle=row["lifecycle"],
        version=row["version"],
        validity=from_columns(row),
        ended=row["ended"],
        context=_context_ref(row),
        possible_duplicate_ids=list(row["dup_ids"]),
        claim=claims[ref],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


async def get_relationship(ctx: WorkspaceContext, relationship_id: UUID) -> RelationshipOut:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        return await fetch_relationship(s, ctx.workspace_id, relationship_id)


def _check_as_of(include_archived: bool, as_of: date | None) -> None:
    if as_of is not None and include_archived:
        raise ValidationFailed(
            "As-of views show active relationships only",
            code="as_of_excludes_archived",
            errors=[{"loc": ["query", "as_of"], "code": "as_of_excludes_archived"}],
        )


async def list_node_relationships(
    ctx: WorkspaceContext, node_id: UUID, *, include_archived: bool, as_of: date | None = None
) -> list[NodeRelationshipOut]:
    """The node's relationships; with ``as_of`` only those valid on that day (business validity,
    active only), each marked ``definite`` or ``possible``."""
    _check_as_of(include_archived, as_of)
    # Unpaged in CP3 (paging deferred to CP4): bounded by a statement timeout instead.
    try:
        return await _list_node_relationships(
            ctx, node_id, include_archived=include_archived, as_of=as_of
        )
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled (statement_timeout)
            raise TraversalTimeout() from None
        raise


async def _list_node_relationships(
    ctx: WorkspaceContext, node_id: UUID, *, include_archived: bool, as_of: date | None
) -> list[NodeRelationshipOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        ws = ctx.workspace_id
        await s.execute(text(TIMEOUT_SQL))
        exists = (
            await s.execute(
                text("SELECT 1 FROM node WHERE workspace_id = :ws AND id = :n"),
                {"ws": ws, "n": node_id},
            )
        ).scalar_one_or_none()
        if exists is None:
            raise NotFound()
        return await incident_relationships(
            s, ws, node_id, include_archived=include_archived, as_of=as_of
        )


async def incident_relationships(
    s: AsyncSession,
    ws: UUID,
    node_id: UUID,
    *,
    include_archived: bool,
    as_of: date | None = None,
    current_limit: int | None = None,
    relationship_label: str | None = None,
    label_from_self: bool = False,
) -> list[NodeRelationshipOut]:
    """The node's relationships from its point of view, sorted by label, other name, id.

    ``include_archived=False`` keeps only active relationships between two active nodes; with
    ``True`` every lifecycle is returned (the impact preview relies on that). ``as_of`` (only
    without ``include_archived``) keeps the rows whose business validity contains that day and
    sets ``as_of_certainty``; rows with unknown bounds are kept and marked ``possible``, never
    dropped. Shared by the HTTP route and (later) AI read tools."""
    _check_as_of(include_archived, as_of)
    rows = (
        (
            await s.execute(
                text(
                    "SELECT r.id, r.source_id, r.lifecycle, r.version, rt.id AS rt_id, "  # noqa: S608
                    f"{VALIDITY_COLUMNS_SQL}, {ENDED_SQL} AS ended, "
                    "rt.key AS rt_key, rt.is_symmetric, rt.forward_label, rt.inverse_label, "
                    "o.id AS o_id, o.display_name AS o_name, "
                    "CASE WHEN ot.is_event THEN coalesce(o.event_status, 'planned') END "
                    "AS o_event_status, CASE WHEN ot.is_event THEN o.starts_on END AS o_starts_on, "
                    "CASE WHEN ot.is_event THEN o.event_channel_id END AS o_event_channel_id, "
                    "ot.id AS ot_id, ot.key AS ot_key, ot.label AS ot_label, "
                    f"ot.color AS ot_color, {_CONTEXT_COLS} "
                    "FROM relationship r "
                    "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
                    "AND rt.id = r.relationship_type_id "
                    "JOIN node me ON me.workspace_id = r.workspace_id AND me.id = :n "
                    "JOIN node o ON o.workspace_id = r.workspace_id "
                    "AND o.id = CASE WHEN r.source_id = :n THEN r.target_id "
                    "ELSE r.source_id END "
                    "JOIN node_type ot ON ot.workspace_id = o.workspace_id "
                    f"AND ot.id = o.node_type_id {_CONTEXT_JOIN}"
                    "WHERE r.workspace_id = :ws AND (r.source_id = :n OR r.target_id = :n) "
                    "AND (:inc OR (r.lifecycle = 'active' AND me.lifecycle = 'active' "
                    "AND o.lifecycle = 'active')) "
                    "AND (CAST(:d AS date) IS NULL OR r.validity @> CAST(:d AS date)) "
                    f"AND (NOT :current OR NOT ({ENDED_SQL})) "
                    "AND (CAST(:label AS text) IS NULL OR lower("
                    "CASE WHEN rt.is_symmetric OR (r.source_id = :n) = :label_from_self "
                    "THEN rt.forward_label ELSE rt.inverse_label END) "
                    "= lower(CAST(:label AS text))) "
                    "ORDER BY r.id LIMIT :lim"
                ),
                {
                    "ws": ws,
                    "n": node_id,
                    "inc": include_archived,
                    "d": as_of,
                    "current": current_limit is not None,
                    "label": relationship_label,
                    "label_from_self": label_from_self,
                    "lim": current_limit,
                },
            )
        )
        .mappings()
        .all()
    )
    claims = await claim_outs(s, ws, [ClaimRef(kind="relationship", id=r["id"]) for r in rows])
    out: list[NodeRelationshipOut] = []
    for r in rows:
        certainty = None if as_of is None else as_of_certainty(cols_of(r), as_of)
        if as_of is not None and certainty is None:  # the range test above already excludes it
            continue
        if r["is_symmetric"]:
            direction, label = "symmetric", r["forward_label"]
        elif r["source_id"] == node_id:  # a self-loop reads as outgoing
            direction, label = "outgoing", r["forward_label"]
        else:
            direction, label = "incoming", r["inverse_label"]
        out.append(
            NodeRelationshipOut(
                id=r["id"],
                relationship_type=RelationshipTypeKey(id=r["rt_id"], key=r["rt_key"]),
                label=label,
                direction=direction,  # pyright: ignore[reportArgumentType]
                other=OtherNodeRef(
                    id=r["o_id"],
                    display_name=r["o_name"],
                    event_status=r["o_event_status"],
                    starts_on=r["o_starts_on"],
                    event_channel_id=r["o_event_channel_id"],
                    type=StyledTypeRef(
                        id=r["ot_id"], key=r["ot_key"], label=r["ot_label"], color=r["ot_color"]
                    ),
                ),
                lifecycle=r["lifecycle"],
                version=r["version"],
                validity=from_columns(r),
                ended=r["ended"],
                context=_context_ref(r),
                possible_duplicate_ids=list(r["dup_ids"]),
                claim=claims[ClaimRef(kind="relationship", id=r["id"])],
                as_of_certainty=certainty,
            )
        )
    out.sort(key=lambda x: (x.label.lower(), x.other.display_name.lower(), str(x.id)))
    return out


# --- Archive / delete impact (G01) ----------------------------------------------------------


def impact_fingerprint(
    node_id: UUID,
    node_version: int,
    rels: list[tuple[UUID, int]],
    evidence_link_ids: list[UUID],
    notes: list[tuple[UUID, int]] | None = None,
) -> str:
    """SHA-256 hex over the node, its version, the sorted (relationship id, version) pairs and
    the sorted evidence link IDs.

    The delete command recomputes it under the node's row lock; any difference means the user
    confirmed a different set of rows than the one that would be deleted (``preview_stale``),
    including evidence attached after the preview (Review Focus 2)."""
    lines = [
        f"{node_id}:{node_version}",
        *(f"{r}:{v}" for r, v in sorted(rels, key=_pair_key)),
        *sorted(str(i) for i in evidence_link_ids),
        *(f"note:{n}:{v}" for n, v in sorted(notes or [], key=_pair_key)),
    ]
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def _pair_key(pair: tuple[UUID, int]) -> str:
    return str(pair[0])


async def node_note_versions(
    session: AsyncSession, workspace_id: UUID, node_id: UUID
) -> list[tuple[UUID, int]]:
    """Every note on the node, any lifecycle: deleting the node deletes them and revisions."""
    rows = await session.execute(
        text("SELECT id, version FROM node_note WHERE workspace_id = :ws AND node_id = :n"),
        {"ws": workspace_id, "n": node_id},
    )
    return [(r[0], r[1]) for r in rows.all()]


# Relationships (any lifecycle) that use the node as their context. Incident ones are excluded:
# they are deleted with the node, so they never block its deletion.
_CONTEXT_USE = (
    "r.workspace_id = :ws AND r.context_node_id = :n AND r.source_id <> :n AND r.target_id <> :n"
)


async def context_uses(session: AsyncSession, workspace_id: UUID, node_id: UUID) -> list[UUID]:
    """Up to 10 relationship IDs that block deleting ``node_id`` (``node_used_as_context``)."""
    rows = await session.execute(
        text(f"SELECT r.id FROM relationship r WHERE {_CONTEXT_USE} ORDER BY r.id LIMIT 10"),  # noqa: S608
        {"ws": workspace_id, "n": node_id},
    )
    return [r[0] for r in rows.all()]


async def fetch_node_impact(session: AsyncSession, workspace_id: UUID, node_id: UUID) -> NodeImpact:
    version = (
        await session.execute(
            text("SELECT version FROM node WHERE workspace_id = :ws AND id = :n"),
            {"ws": workspace_id, "n": node_id},
        )
    ).scalar_one_or_none()
    if version is None:
        raise NotFound()
    rels = await incident_relationships(session, workspace_id, node_id, include_archived=True)
    context_count = (
        await session.execute(
            text(f"SELECT count(*) FROM relationship r WHERE {_CONTEXT_USE}"),  # noqa: S608
            {"ws": workspace_id, "n": node_id},
        )
    ).scalar_one()
    link_ids, evidence = await node_evidence(session, workspace_id, node_id)
    notes = await node_note_versions(session, workspace_id, node_id)
    return NodeImpact(
        node_id=node_id,
        version=version,
        relationship_count=len(rels),
        active_relationship_count=sum(1 for r in rels if r.lifecycle == "active"),
        relationships=rels[:IMPACT_RELATIONSHIP_LIMIT],
        context_relationship_count=context_count,
        evidence_count=len(link_ids),
        evidence=evidence,
        note_count=len(notes),
        fingerprint=impact_fingerprint(
            node_id, version, [(r.id, r.version) for r in rels], link_ids, notes
        ),
    )


async def node_impact(ctx: WorkspaceContext, node_id: UUID) -> NodeImpact:
    try:
        async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
            assert ctx.workspace_id is not None
            await s.execute(text(TIMEOUT_SQL))
            return await fetch_node_impact(s, ctx.workspace_id, node_id)
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled (statement_timeout)
            raise TraversalTimeout() from None
        raise


# --- Neighbourhood -------------------------------------------------------------------------

HUB_LIMIT = 200
TOTAL_NODES_BOUND = 2000
MAX_TYPE_FILTERS = 50
MAX_DEPTH = 2
MAX_NODES = 300  # neighbourhood ``limit`` and edges ``ids`` upper bound
MAX_EDGES = 5000  # hard bound on edges returned among at most MAX_NODES nodes


# The canvas shows current facts: active relationships that have not ended (plan M1.4 decision
# 5). Ended relationships stay listed on the entity page and in as-of views.
# The most records "Show all" puts on the canvas.
SHOW_ALL_NODES = 300
_SHOWN = f"r.lifecycle = 'active' AND NOT {ENDED_SQL}"
# The assignment is the source of truth for these current graph edges. The namespace and
# endpoint IDs keep an edge stable across reads, including the merged graph-edges response.
_STAKEHOLDER_LABELS = {
    "champion": ("has champion", "champions"),
    "economic_buyer": ("has economic buyer", "is economic buyer for"),
}
_STAKEHOLDER_TYPE_IDS = {
    f"medpicc:{role}": uuid5(NAMESPACE_URL, f"octopus:medpicc:{role}")
    for role in _STAKEHOLDER_LABELS
}
_STAKEHOLDER_VALUES = ", ".join(
    f"('{role}', '{_STAKEHOLDER_TYPE_IDS[f'medpicc:{role}']}'::uuid)"
    for role in _STAKEHOLDER_LABELS
)
_STAKEHOLDER_JOIN = f"""
    FROM opportunity_tag tag
    JOIN node op ON op.workspace_id = tag.workspace_id AND op.id = tag.opportunity_id
        AND op.lifecycle = 'active'
    JOIN node_type nt ON nt.workspace_id = op.workspace_id AND nt.id = op.node_type_id
        AND nt.key = 'opportunity' AND nt.archived_at IS NULL
    JOIN node person ON person.workspace_id = tag.workspace_id AND person.id = tag.node_id
        AND person.lifecycle = 'active'
    JOIN (VALUES {_STAKEHOLDER_VALUES}) AS role(key, id) ON role.key = ANY(tag.tags)
"""
_STAKEHOLDER_ADJACENCY = " UNION ALL ".join(
    f"SELECT tag.{source}, tag.{target}, role.id "
    f"{_STAKEHOLDER_JOIN} WHERE tag.workspace_id = :ws "
    f"AND tag.{source} = ANY(CAST(:ids AS uuid[])) "
    "AND (CAST(:stakeholder_op AS uuid) IS NULL OR tag.opportunity_id = :stakeholder_op)"
    for source, target in (("opportunity_id", "node_id"), ("node_id", "opportunity_id"))
)


async def _stakeholder_edges(
    s: AsyncSession,
    ws: UUID,
    ids: list[UUID],
    types: list[UUID] | None,
    limit: int,
    opportunity_id: UUID | None = None,
) -> list[NeighbourhoodEdge]:
    if limit <= 0 or (
        types is not None and not any(t in types for t in _STAKEHOLDER_TYPE_IDS.values())
    ):
        return []
    rows = (
        await s.execute(
            text(f"""
                SELECT tag.opportunity_id, tag.node_id, role.key
                {_STAKEHOLDER_JOIN}
                WHERE tag.workspace_id = :ws
                    AND tag.opportunity_id = ANY(CAST(:ids AS uuid[]))
                    AND tag.node_id = ANY(CAST(:ids AS uuid[]))
                    AND (CAST(:op AS uuid) IS NULL OR tag.opportunity_id = :op)
                    AND (CAST(:types AS uuid[]) IS NULL OR role.id = ANY(CAST(:types AS uuid[])))
                ORDER BY tag.opportunity_id, tag.node_id, role.key LIMIT :limit
            """),
            {"ws": ws, "ids": ids, "types": types, "limit": limit, "op": opportunity_id},
        )
    ).all()
    return [
        NeighbourhoodEdge(
            id=uuid5(NAMESPACE_URL, f"octopus:stakeholder:{ws}:{source}:{target}:{role}"),
            source_id=source,
            target_id=target,
            type_key=f"medpicc:{role}",
            label=_STAKEHOLDER_LABELS[role][0],
            inverse_label=_STAKEHOLDER_LABELS[role][1],
            is_symmetric=False,
            stakeholder_role=role,
        )
        for source, target, role in rows
    ]


_EDGES_OF = (
    "SELECT r.source_id AS n, r.target_id AS o, r.relationship_type_id AS t "  # noqa: S608
    "FROM relationship r "
    "JOIN node x ON x.workspace_id = r.workspace_id AND x.id = r.target_id "
    "AND x.lifecycle = 'active' "
    f"WHERE r.workspace_id = :ws AND {_SHOWN} "
    "AND r.source_id = ANY(CAST(:ids AS uuid[])) "
    "UNION ALL "
    "SELECT r.target_id, r.source_id, r.relationship_type_id FROM relationship r "
    "JOIN node x ON x.workspace_id = r.workspace_id AND x.id = r.source_id "
    "AND x.lifecycle = 'active' "
    f"WHERE r.workspace_id = :ws AND {_SHOWN} "
    "AND r.target_id = ANY(CAST(:ids AS uuid[]))"
)
_EDGES_WITH_STAKEHOLDERS = f"{_EDGES_OF} UNION ALL {_STAKEHOLDER_ADJACENCY}"
_TYPE_FILTER = "(CAST(:types AS uuid[]) IS NULL OR e.t = ANY(CAST(:types AS uuid[])))"


async def _traverse(
    s: AsyncSession,
    ws: UUID,
    focus: UUID,
    depth: int,
    types: list[UUID] | None,
    *,
    stakeholders: bool,
    opportunity_id: UUID | None,
) -> dict[UUID, int]:
    """Breadth-first, one indexed query per level. Hubs (degree > HUB_LIMIT) are not expanded."""
    adjacency = _EDGES_WITH_STAKEHOLDERS if stakeholders else _EDGES_OF
    seen: dict[UUID, int] = {focus: 0}
    frontier: list[UUID] = [focus]
    for level in range(1, depth + 1):
        if level > 1:
            deg = await _degrees(
                s, ws, frontier, types, stakeholders=stakeholders, opportunity_id=opportunity_id
            )
            frontier = [n for n in frontier if deg.get(n, (0, 0))[0] <= HUB_LIMIT]
        if not frontier:
            break
        rows = (
            await s.execute(
                text(
                    f"SELECT DISTINCT e.o FROM ({adjacency}) e WHERE {_TYPE_FILTER} "  # noqa: S608
                    "ORDER BY e.o LIMIT :bound"
                ),
                {
                    "ws": ws,
                    "ids": frontier,
                    "types": types,
                    "bound": TOTAL_NODES_BOUND + 2,
                    "stakeholder_op": opportunity_id,
                },
            )
        ).all()
        frontier = list[UUID]()
        for (other,) in sorted(rows, key=lambda r: str(r[0])):
            if other not in seen and len(seen) <= TOTAL_NODES_BOUND:
                seen[other] = level
                frontier.append(other)
    return seen


async def _degrees(
    s: AsyncSession,
    ws: UUID,
    ids: list[UUID],
    types: list[UUID] | None,
    *,
    stakeholders: bool = False,
    opportunity_id: UUID | None = None,
) -> dict[UUID, tuple[int, int]]:
    """(unfiltered active degree, filtered neighbours outside ``ids``) per node."""
    adjacency = _EDGES_WITH_STAKEHOLDERS if stakeholders else _EDGES_OF
    rows = (
        await s.execute(
            text(
                "SELECT e.n, count(*) AS deg, "  # noqa: S608 - fixed literals
                f"count(DISTINCT e.o) FILTER (WHERE {_TYPE_FILTER} "
                "AND e.o <> ALL(CAST(:ids AS uuid[]))) AS outside "
                f"FROM ({adjacency}) e GROUP BY e.n"
            ),
            {"ws": ws, "ids": ids, "types": types, "stakeholder_op": opportunity_id},
        )
    ).all()
    return {r[0]: (int(r[1]), int(r[2])) for r in rows}


async def _endpoint_lifecycle(s: AsyncSession, ws: UUID, node_id: UUID) -> None:
    """A traversal endpoint must exist in this workspace (else 404, identical for foreign and
    missing IDs) and be active (else 422 ``node_archived``)."""
    lifecycle = (
        await s.execute(
            text("SELECT lifecycle FROM node WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": node_id},
        )
    ).scalar_one_or_none()
    if lifecycle is None:
        raise NotFound()
    if lifecycle != "active":
        raise ValidationFailed("Node is archived", code="node_archived")


async def _resolve_type_keys(
    s: AsyncSession, ws: UUID, keys: list[str] | None, *, include_stakeholders: bool = False
) -> list[UUID] | None:
    """Relationship type keys to IDs; ``None`` means no filter. Unknown keys are rejected."""
    if keys is None:
        return None
    virtual = _STAKEHOLDER_TYPE_IDS if include_stakeholders else {}
    stored_keys = [key for key in keys if key not in virtual]
    found = (
        await s.execute(
            text(
                "SELECT id, key FROM relationship_type "
                "WHERE workspace_id = :ws AND key = ANY(:keys)"
            ),
            {"ws": ws, "keys": stored_keys},
        )
    ).all()
    if {r[1] for r in found} != set(stored_keys):  # unknown is not zero
        raise ValidationFailed(
            "Unknown relationship type",
            code="unknown_relationship_type",
            errors=[{"loc": ["query", "types"], "code": "unknown_relationship_type"}],
        )
    return [r[0] for r in found] + [virtual[key] for key in keys if key in virtual]


async def _node_info(s: AsyncSession, ws: UUID, ids: Sequence[UUID]) -> dict[UUID, Any]:
    """Display fields and distinct active neighbours, excluding map navigation links."""
    rows = (
        await s.execute(
            text(
                f"""
                WITH info AS MATERIALIZED (
                    SELECT n.id, n.display_name, n.is_draft, n.groups, nt.id AS t_id,
                        CASE WHEN nt.has_power_interest THEN n.power_interest END
                            AS power_interest,
                        CASE WHEN nt.is_event THEN coalesce(n.event_status, 'planned') END
                            AS event_status, n.starts_on,
                        CASE WHEN nt.is_event THEN n.event_channel_id END AS event_channel_id,
                        nt.is_event AND n.is_important AS is_important,
                        CASE WHEN nt.is_milestone
                            THEN coalesce(n.milestone_status, 'not_started') END
                            AS milestone_status,
                        nt.key AS t_key, nt.label AS t_label, nt.color AS t_color,
                        nt.secondary_display_property_id
                    FROM node n JOIN node_type nt ON nt.workspace_id = n.workspace_id
                        AND nt.id = n.node_type_id
                    WHERE n.workspace_id = :ws AND n.id = ANY(CAST(:ids AS uuid[]))
                ), incident AS (
                    SELECT r.source_id AS n, r.target_id AS o, r.relationship_type_id AS t
                    FROM relationship r WHERE r.workspace_id = :ws AND {_SHOWN}
                        AND r.source_id = ANY(CAST(:ids AS uuid[]))
                    UNION ALL
                    SELECT r.target_id, r.source_id, r.relationship_type_id
                    FROM relationship r WHERE r.workspace_id = :ws AND {_SHOWN}
                        AND r.target_id = ANY(CAST(:ids AS uuid[]))
                ), connections AS MATERIALIZED (
                    SELECT DISTINCT e.n, e.o FROM incident e
                    WHERE e.o <> e.n AND e.t IS DISTINCT FROM (
                        SELECT id FROM relationship_type WHERE workspace_id = :ws
                            AND key = 'present_on_map'
                    )
                ), neighbours AS MATERIALIZED (
                    SELECT id, groups FROM node WHERE workspace_id = :ws AND lifecycle = 'active'
                        AND id = ANY(ARRAY(SELECT DISTINCT o FROM connections))
                ), counts AS (
                    SELECT e.n, count(*) AS neighbour_count,
                        count(*) FILTER (
                            WHERE cardinality(n.groups) > 0 AND cardinality(o.groups) > 0
                            AND NOT EXISTS (
                                SELECT 1 FROM unnest(n.groups) AS own(name)
                                JOIN unnest(o.groups) AS other(name)
                                    ON lower(own.name) = lower(other.name)
                            )
                        ) AS cross_group_neighbour_count
                    FROM connections e
                    JOIN info n ON n.id = e.n
                    JOIN neighbours o ON o.id = e.o
                    GROUP BY e.n
                )
                SELECT n.*,
                    coalesce(c.neighbour_count, 0) AS neighbour_count,
                    coalesce(c.cross_group_neighbour_count, 0) AS cross_group_neighbour_count,
                    subtitle.value AS secondary_display_value
                FROM info n LEFT JOIN counts c ON c.n = n.id
                LEFT JOIN LATERAL (
                    SELECT CASE
                        WHEN pd.datatype = 'user_ref' THEN (
                            SELECT to_jsonb(u.display_name)
                            FROM membership m JOIN user_account u ON u.id = m.user_id
                            WHERE m.workspace_id = :ws AND m.user_id::text = (pv.value #>> '{{}}')
                        )
                        WHEN jsonb_typeof(pv.value) = 'string'
                            THEN to_jsonb(left(pv.value #>> '{{}}', 512))
                        ELSE pv.value
                    END AS value
                    FROM property_value pv JOIN property_def pd
                        ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id
                    WHERE pv.workspace_id = :ws AND pv.node_id = n.id AND pv.lifecycle = 'active'
                        AND pv.property_def_id = n.secondary_display_property_id
                        AND pv.value_state = 'value'
                    LIMIT 1
                ) subtitle ON n.secondary_display_property_id IS NOT NULL
                """  # noqa: S608 - only the fixed, workspace-scoped traversal SQL is interpolated
            ),
            {"ws": ws, "ids": list(ids)},
        )
    ).mappings()
    return {r["id"]: r for r in rows.all()}


def _neighbourhood_node(
    i: Any,
    *,
    depth: int,
    degrees: tuple[int, int],
    hub_counts: bool,
    collapse: CollapseRef | None,
) -> NeighbourhoodNode:
    degree, outside = degrees
    return NeighbourhoodNode(
        id=i["id"],
        display_name=i["display_name"],
        secondary_display=(
            GraphSecondaryValue(
                property_id=i["secondary_display_property_id"], value=i["secondary_display_value"]
            )
            if i["secondary_display_value"] is not None
            else None
        ),
        groups=i["groups"],
        power_interest=i["power_interest"],
        event_status=i["event_status"],
        event_channel_id=i["event_channel_id"],
        is_important=bool(i["is_important"]),
        milestone_status=i["milestone_status"],
        starts_on=i["starts_on"],
        type=StyledTypeRef(id=i["t_id"], key=i["t_key"], label=i["t_label"], color=i["t_color"]),
        is_draft=i["is_draft"],
        depth=depth,
        expandable=outside > 0 or (hub_counts and degree > HUB_LIMIT),
        neighbour_count=i["neighbour_count"],
        cross_group_neighbour_count=i["cross_group_neighbour_count"],
        collapse=collapse,
    )


async def get_neighbourhood(
    ctx: WorkspaceContext,
    focus: UUID,
    *,
    depth: int,
    type_keys: list[str] | None,
    limit: int,
    opportunity_id: UUID | None = None,
    medpicc_overview: bool = False,
    show_all: bool = False,
) -> Neighbourhood:
    # Bounds are enforced here too, not only by the HTTP layer: every caller shares them.
    if depth < 1 or depth > MAX_DEPTH:
        raise ValidationFailed(
            "Depth must be 1 or 2",
            errors=[{"loc": ["query", "depth"], "code": "out_of_range"}],
        )
    if limit < 1 or limit > MAX_NODES:
        raise ValidationFailed(
            f"Limit must be between 1 and {MAX_NODES}",
            errors=[{"loc": ["query", "limit"], "code": "out_of_range"}],
        )
    if type_keys is not None and len(type_keys) > MAX_TYPE_FILTERS:
        raise ValidationFailed(
            "Too many relationship type filters",
            code="too_many_filters",
            errors=[{"loc": ["query", "types"], "code": "too_many_filters"}],
        )
    try:
        async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
            assert ctx.workspace_id is not None
            ws = ctx.workspace_id
            await s.execute(text(TIMEOUT_SQL))
            await _endpoint_lifecycle(s, ws, focus)
            types = await _resolve_type_keys(s, ws, type_keys, include_stakeholders=True)
            stakeholders = bool(
                (
                    await s.execute(
                        text("""
                    SELECT 1 FROM opportunity_tag WHERE workspace_id = :ws
                        AND tags && ARRAY['champion', 'economic_buyer'] LIMIT 1
                """),
                        {"ws": ws},
                    )
                ).scalar_one_or_none()
            )
            reached = await _traverse(
                s, ws, focus, depth, types, stakeholders=stakeholders, opportunity_id=opportunity_id
            )
            opportunities: set[UUID] = set()
            if medpicc_overview and opportunity_id is None:
                opportunities = set(
                    (
                        await s.execute(
                            text("""
                            SELECT n.id FROM node n
                            JOIN node_type nt ON nt.workspace_id = n.workspace_id
                                AND nt.id = n.node_type_id
                            WHERE n.workspace_id = :ws AND n.lifecycle = 'active'
                                AND nt.key = 'opportunity' AND nt.archived_at IS NULL
                            ORDER BY n.id LIMIT :limit
                        """),
                            {"ws": ws, "limit": limit + 1},
                        )
                    ).scalars()
                )
                for node_id in opportunities:
                    reached.setdefault(node_id, 1)
            medpicc = (
                await _opportunity_view(s, ws, opportunity_id, opportunities, reached, types, limit)
                if opportunity_id or opportunities
                else {}
            )
            if medpicc_overview and opportunity_id is None and len(reached) <= limit:
                remaining = (
                    await s.execute(
                        text("""
                            SELECT id FROM node
                            WHERE workspace_id = :ws AND lifecycle = 'active'
                                AND NOT (id = ANY(CAST(:reached AS uuid[])))
                            ORDER BY id LIMIT :limit
                        """),
                        {"ws": ws, "reached": list(reached), "limit": limit + 1 - len(reached)},
                    )
                ).scalars()
                for node_id in remaining:
                    reached[node_id] = 2
            # "Show all": after the focus and its neighbours, the most-connected other records,
            # up to SHOW_ALL_NODES in total. A view setting; it reads the same active records.
            rank: dict[UUID, int] = {}
            all_records: int | None = None
            if show_all:
                all_records = (
                    await s.execute(
                        text("""
                            SELECT count(*) FROM node n
                            JOIN node_type nt ON nt.workspace_id = n.workspace_id
                                AND nt.id = n.node_type_id
                            WHERE n.workspace_id = :ws AND n.lifecycle = 'active'
                                AND nt.archived_at IS NULL
                        """),
                        {"ws": ws},
                    )
                ).scalar_one()
                limit = min(limit, SHOW_ALL_NODES)
                others = (
                    await s.execute(
                        text(f"""
                            SELECT n.id FROM node n
                            JOIN node_type nt ON nt.workspace_id = n.workspace_id
                                AND nt.id = n.node_type_id
                            WHERE n.workspace_id = :ws AND n.lifecycle = 'active'
                                AND nt.archived_at IS NULL
                                AND NOT (n.id = ANY(CAST(:reached AS uuid[])))
                            ORDER BY (
                                SELECT count(*) FROM relationship r
                                WHERE r.workspace_id = :ws AND {_SHOWN}
                                    AND (r.source_id = n.id OR r.target_id = n.id)
                            ) DESC, n.id
                            LIMIT :limit
                        """),  # noqa: S608 - _SHOWN is a constant
                        {
                            "ws": ws,
                            "reached": list(reached),
                            "limit": max(0, limit + 1 - len(reached)),
                        },
                    )
                ).scalars()
                for position, node_id in enumerate(others):
                    reached[node_id] = 2
                    rank[node_id] = position + 1
            ordered = sorted(
                reached,
                key=lambda n: (
                    n != focus,
                    n not in opportunities,
                    n not in medpicc,
                    reached[n],
                    rank.get(n, 0),
                    str(n),
                ),
            )
            kept = ordered[:limit]
            truncated = len(ordered) > limit
            info = await _node_info(s, ws, kept)
            deg = await _degrees(
                s, ws, kept, types, stakeholders=stakeholders, opportunity_id=opportunity_id
            )
            collapse = await association_collapse(s, ws, kept)
            stakeholder_edges = (
                await _stakeholder_edges(s, ws, kept, types, MAX_EDGES, opportunity_id)
                if stakeholders
                else []
            )
            edge_rows = (
                (
                    await s.execute(
                        text(
                            "SELECT r.id, r.source_id, r.target_id, rt.key, "  # noqa: S608
                            "rt.forward_label, "
                            "rt.inverse_label, rt.is_symmetric FROM relationship r "
                            "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
                            "AND rt.id = r.relationship_type_id "
                            f"WHERE r.workspace_id = :ws AND {_SHOWN} "
                            "AND r.source_id = ANY(:ids) AND r.target_id = ANY(:ids) "
                            "AND (CAST(:types AS uuid[]) IS NULL "
                            "OR r.relationship_type_id = ANY(CAST(:types AS uuid[]))) "
                            "ORDER BY r.id LIMIT :lim"
                        ),
                        {
                            "ws": ws,
                            "ids": kept,
                            "types": types,
                            "lim": MAX_EDGES - len(stakeholder_edges),
                        },
                    )
                )
                .mappings()
                .all()
            )
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled (statement_timeout)
            raise TraversalTimeout() from None
        raise
    nodes = [
        _neighbourhood_node(
            info[n],
            depth=reached[n],
            degrees=deg.get(n, (0, 0)),
            hub_counts=n != focus,
            collapse=collapse.get(n),
        )
        for n in kept
    ]
    return Neighbourhood(
        focus_id=focus,
        nodes=nodes,
        edges=[*stakeholder_edges, *(_edge(e) for e in edge_rows)],
        truncated=truncated,
        total_nodes=min(
            len(ordered) if all_records is None else max(all_records, len(kept)),
            TOTAL_NODES_BOUND,
        ),
        medpicc={n: medpicc[n] for n in kept if n in medpicc},
    )


async def _opportunity_view(
    s: AsyncSession,
    ws: UUID,
    opportunity_id: UUID | None,
    opportunities: set[UUID],
    reached: dict[UUID, int],
    types: list[UUID] | None,
    limit: int,
) -> dict[UUID, MedpiccAssignment]:
    if opportunity_id:
        await require_opportunity(s, ws, opportunity_id)
    rows = (
        await s.execute(
            text("""
        SELECT t.node_id,
            CASE WHEN :overview THEN array_agg(DISTINCT tag.value ORDER BY tag.value)
                ELSE array_agg(tag.value ORDER BY tag.position) END AS tags,
            max(t.version) AS version
        FROM opportunity_tag t
        JOIN node n ON n.workspace_id = t.workspace_id AND n.id = t.node_id
        CROSS JOIN LATERAL unnest(t.tags) WITH ORDINALITY AS tag(value, position)
        WHERE t.workspace_id = :ws AND t.opportunity_id = ANY(CAST(:opportunities AS uuid[]))
            AND n.lifecycle = 'active'
        GROUP BY t.node_id ORDER BY t.node_id LIMIT :limit
    """),
            {
                "ws": ws,
                "opportunities": [opportunity_id] if opportunity_id else list(opportunities),
                "overview": opportunity_id is None,
                "limit": limit + 1,
            },
        )
    ).all()
    assignments = {
        row.node_id: MedpiccAssignment(tags=row.tags, version=row.version) for row in rows
    }
    for node_id in assignments:
        reached.setdefault(node_id, 1)
    anchors = opportunities.union(assignments)
    if anchors and len(reached) <= limit:
        neighbours = (
            await s.execute(
                text(
                    f"SELECT DISTINCT e.o FROM ({_EDGES_OF}) e WHERE {_TYPE_FILTER} "  # noqa: S608
                    "ORDER BY e.o LIMIT :limit"
                ),
                {"ws": ws, "ids": list(anchors), "types": types, "limit": limit + 1},
            )
        ).scalars()
        for node_id in neighbours:
            reached.setdefault(node_id, 2)
    return assignments


# The collapse projection (plan M1.4 decision 10): for association nodes, the shown (active, not
# ended) participant relationships of roles that have a display slot.
_COLLAPSE_SQL = text(
    "SELECT r.source_id AS a, d.display_slot AS slot, r.id AS rel_id, r.target_id AS o "  # noqa: S608
    "FROM relationship r "
    "JOIN node a ON a.workspace_id = r.workspace_id AND a.id = r.source_id "
    "JOIN node_type nt ON nt.workspace_id = a.workspace_id AND nt.id = a.node_type_id "
    "AND nt.is_association "
    "JOIN association_participant_def d ON d.workspace_id = r.workspace_id "
    "AND d.node_type_id = a.node_type_id AND d.relationship_type_id = r.relationship_type_id "
    "AND d.display_slot IS NOT NULL "
    "JOIN node o ON o.workspace_id = r.workspace_id AND o.id = r.target_id "
    "AND o.lifecycle = 'active' "
    f"WHERE r.workspace_id = :ws AND {_SHOWN} AND r.source_id = ANY(CAST(:ids AS uuid[])) "
    "ORDER BY r.id"
)


async def association_collapse(
    s: AsyncSession, ws: UUID, node_ids: list[UUID]
) -> dict[UUID, CollapseRef]:
    """Collapse references for the association nodes among ``node_ids``: set when the node has
    exactly one shown participant in each display slot (otherwise absent: it shows as a node).
    A read, so the canvas and later AI tools share one definition."""
    if not node_ids:
        return {}
    rows = (await s.execute(_COLLAPSE_SQL, {"ws": ws, "ids": node_ids})).mappings().all()
    slots: dict[UUID, dict[int, list[tuple[UUID, UUID]]]] = {}
    for r in rows:
        slots.setdefault(r["a"], {}).setdefault(r["slot"], []).append((r["o"], r["rel_id"]))
    out: dict[UUID, CollapseRef] = {}
    for node_id, by_slot in slots.items():
        one, two = by_slot.get(1, []), by_slot.get(2, [])
        if len(one) == 1 and len(two) == 1:
            out[node_id] = CollapseRef(
                source_id=one[0][0], target_id=two[0][0], edge_ids=[one[0][1], two[0][1]]
            )
    return out


def _edge(e: Any) -> NeighbourhoodEdge:
    return NeighbourhoodEdge(
        id=e["id"],
        type_key=e["key"],
        source_id=e["source_id"],
        target_id=e["target_id"],
        label=e["forward_label"],
        inverse_label=e["inverse_label"],
        is_symmetric=e["is_symmetric"],
    )


async def get_graph_edges(ctx: WorkspaceContext, node_ids: list[UUID]) -> GraphEdges:
    """Active, not ended relationships among ``node_ids`` (both endpoints listed and active).

    The graph view calls this with every node it shows, so links between nodes that arrived
    from different neighbourhood responses are not lost. Unknown and foreign IDs simply match
    nothing (no existence oracle); the workspace filter and RLS scope every row.
    """
    ids = list(dict.fromkeys(node_ids))
    if not 1 <= len(ids) <= MAX_NODES:
        raise ValidationFailed(
            f"Between 1 and {MAX_NODES} node IDs are required",
            errors=[{"loc": ["query", "ids"], "code": "too_many_items" if ids else "required"}],
        )
    try:
        async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
            assert ctx.workspace_id is not None
            await s.execute(text(TIMEOUT_SQL))
            stakeholder_edges = await _stakeholder_edges(s, ctx.workspace_id, ids, None, MAX_EDGES)
            rows = (
                (
                    await s.execute(
                        text(
                            "SELECT r.id, r.source_id, r.target_id, rt.key, "  # noqa: S608
                            "rt.forward_label, "
                            "rt.inverse_label, rt.is_symmetric FROM relationship r "
                            "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
                            "AND rt.id = r.relationship_type_id "
                            "JOIN node sn ON sn.workspace_id = r.workspace_id "
                            "AND sn.id = r.source_id AND sn.lifecycle = 'active' "
                            "JOIN node tn ON tn.workspace_id = r.workspace_id "
                            "AND tn.id = r.target_id AND tn.lifecycle = 'active' "
                            f"WHERE r.workspace_id = :ws AND {_SHOWN} "
                            "AND r.source_id = ANY(CAST(:ids AS uuid[])) "
                            "AND r.target_id = ANY(CAST(:ids AS uuid[])) "
                            "ORDER BY r.id LIMIT :lim"
                        ),
                        {
                            "ws": ctx.workspace_id,
                            "ids": ids,
                            "lim": MAX_EDGES - len(stakeholder_edges),
                        },
                    )
                )
                .mappings()
                .all()
            )
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled (statement_timeout)
            raise TraversalTimeout() from None
        raise
    return GraphEdges(edges=[*stakeholder_edges, *(_edge(e) for e in rows)])


# --- Paths (plan M1.5 decision 6) ----------------------------------------------------------

MAX_PATH_LENGTH = 4
MAX_PATHS = 5
DEFAULT_PATHS = 3
PATH_CANDIDATE_BOUND = 1000

# _EDGES_OF with the relationship ID: (node, other active endpoint, type, relationship) for every
# shown relationship of the listed nodes, in either direction.
_ADJ_OF = (
    "SELECT r.source_id AS n, r.target_id AS o, r.relationship_type_id AS t, "  # noqa: S608
    "r.id AS rel FROM relationship r "
    "JOIN node x ON x.workspace_id = r.workspace_id AND x.id = r.target_id "
    "AND x.lifecycle = 'active' "
    f"WHERE r.workspace_id = :ws AND {_SHOWN} "
    "AND (CAST(:as_of AS date) IS NULL OR r.validity @> CAST(:as_of AS date)) "
    "AND r.source_id = ANY(CAST(:ids AS uuid[])) "
    "UNION ALL "
    "SELECT r.target_id, r.source_id, r.relationship_type_id, r.id FROM relationship r "
    "JOIN node x ON x.workspace_id = r.workspace_id AND x.id = r.source_id "
    "AND x.lifecycle = 'active' "
    f"WHERE r.workspace_id = :ws AND {_SHOWN} "
    "AND (CAST(:as_of AS date) IS NULL OR r.validity @> CAST(:as_of AS date)) "
    "AND r.target_id = ANY(CAST(:ids AS uuid[]))"
)

_Edges = dict[UUID, tuple[UUID, UUID]]  # relationship ID -> its two endpoints
_Path = tuple[list[UUID], list[UUID]]  # (node IDs, relationship IDs)


async def _collect_adjacency(
    s: AsyncSession,
    ws: UUID,
    a: UUID,
    b: UUID,
    max_length: int,
    types: list[UUID] | None,
    *,
    as_of: date | None = None,
) -> tuple[_Edges, bool]:
    """Bidirectional breadth-first search: one indexed query per level, from the smaller
    frontier (ties: the shallower side), until the two depths sum to ``max_length``.

    A hub (degree > HUB_LIMIT, endpoints excepted) is reached but never expanded: the two
    searches may meet at a hub, but neither walks through one. A side whose frontier holds
    only hubs is exhausted; the other side keeps expanding while the depths still sum to at
    most ``max_length``, so A-H-Y-B is found by meeting at H. A side with an empty frontier
    has explored its whole component, so the search ends.

    Returns every relationship of an expanded node, which covers every path of length
    <= ``max_length`` unless the search was cut short (second value): a hub was reached but
    not expanded, or a level hit TOTAL_NODES_BOUND."""
    edges: _Edges = {}
    truncated = False
    seen: tuple[set[UUID], set[UUID]] = ({a}, {b})
    frontier: list[list[UUID]] = [[a], [b]]
    depth = [0, 0]
    exhausted = [False, False]
    degree: dict[UUID, int] = {}
    while depth[0] + depth[1] < max_length:
        if exhausted[0] and exhausted[1]:
            break
        if exhausted[0] or exhausted[1]:
            side = 1 if exhausted[0] else 0
        else:
            # The smaller frontier; on a tie the shallower side, so the searches meet midway.
            side = 0 if (len(frontier[0]), depth[0]) <= (len(frontier[1]), depth[1]) else 1
        if not frontier[side]:
            break  # this side's whole component is collected: nothing more can join a and b
        unknown = [n for n in frontier[side] if n not in (a, b) and n not in degree]
        if unknown:
            degree.update({n: d[0] for n, d in (await _degrees(s, ws, unknown, types)).items()})
        kept = [n for n in frontier[side] if n in (a, b) or degree.get(n, 0) <= HUB_LIMIT]
        truncated = truncated or len(kept) < len(frontier[side])
        if not kept:
            exhausted[side] = True  # only hubs left; the other side may still meet one
            continue
        rows = (
            await s.execute(
                text(
                    f"SELECT e.n, e.o, e.rel FROM ({_ADJ_OF}) e WHERE {_TYPE_FILTER} "  # noqa: S608
                    "ORDER BY e.n, e.o, e.rel LIMIT :bound"
                ),
                {
                    "ws": ws,
                    "ids": kept,
                    "types": types,
                    "bound": TOTAL_NODES_BOUND + 1,
                    "as_of": as_of,
                },
            )
        ).all()
        if len(rows) > TOTAL_NODES_BOUND:
            truncated = True
            rows = rows[:TOTAL_NODES_BOUND]
        following: list[UUID] = []
        for n, o, rel in rows:
            edges.setdefault(rel, (n, o))
            if o not in seen[side]:
                seen[side].add(o)
                following.append(o)
        frontier[side] = following
        depth[side] += 1
    return edges, truncated


def _path_key(p: _Path) -> tuple[int, list[str], list[str]]:
    return (len(p[1]), [str(n) for n in p[0]], [str(r) for r in p[1]])


def _enumerate_paths(
    edges: _Edges, a: UUID, b: UUID, max_length: int, limit: int
) -> tuple[list[_Path], bool]:
    """Simple paths from ``a`` to ``b`` over ``edges`` (undirected), shortest first, then by the
    node ID sequence, then the relationship ID sequence. Stops after ``limit`` paths or
    PATH_CANDIDATE_BOUND partial paths (second value: the bound was hit); a length cut short by
    the bound is dropped, so every listed length is complete."""
    adj: dict[UUID, list[tuple[UUID, UUID]]] = {}
    for rel, (n, o) in edges.items():
        adj.setdefault(n, []).append((o, rel))
        adj.setdefault(o, []).append((n, rel))
    dist = {b: 0}  # hops to b, for pruning
    queue = [b]
    for n in queue:
        for o, _ in adj.get(n, []):
            if o not in dist:
                dist[o] = dist[n] + 1
                queue.append(o)
    if a not in dist or dist[a] > max_length:
        return [], False
    found: list[_Path] = []
    candidates = 0
    for length in range(dist[a], max_length + 1):
        batch: list[_Path] = []
        stack: list[_Path] = [([a], [])]
        while stack and candidates <= PATH_CANDIDATE_BOUND:
            nodes, rels = stack.pop()
            if nodes[-1] == b:
                batch.append((nodes, rels))
                continue
            for o, rel in adj.get(nodes[-1], []):
                hops = len(rels) + 1
                if o in nodes or hops + dist.get(o, max_length + 1) > length:
                    continue
                if o == b and hops != length:
                    continue
                candidates += 1
                stack.append(([*nodes, o], [*rels, rel]))
        if candidates > PATH_CANDIDATE_BOUND:
            break  # this length did not finish: list only the lengths that did
        found.extend(sorted(batch, key=_path_key))
        if len(found) >= limit:
            break
    return found[:limit], candidates > PATH_CANDIDATE_BOUND


async def find_paths(
    ctx: WorkspaceContext,
    from_id: UUID,
    to_id: UUID,
    *,
    max_length: int = MAX_PATH_LENGTH,
    limit: int = DEFAULT_PATHS,
    type_keys: list[str] | None = None,
    as_of: date | None = None,
) -> GraphPaths:
    """How are two entities connected? Up to ``limit`` shortest simple paths of at most
    ``max_length`` current relationships (active, not ended, between active nodes), followed in
    either direction. A read, scoped to the workspace, shared by the HTTP route and AI tools."""
    # Bounds are enforced here, not only by the HTTP layer: every caller shares them.
    if max_length < 1 or max_length > MAX_PATH_LENGTH:
        raise ValidationFailed(
            f"Maximum length must be between 1 and {MAX_PATH_LENGTH}",
            errors=[{"loc": ["query", "max_length"], "code": "out_of_range"}],
        )
    if limit < 1 or limit > MAX_PATHS:
        raise ValidationFailed(
            f"Limit must be between 1 and {MAX_PATHS}",
            errors=[{"loc": ["query", "limit"], "code": "out_of_range"}],
        )
    if type_keys is not None and len(type_keys) > MAX_TYPE_FILTERS:
        raise ValidationFailed(
            "Too many relationship type filters",
            code="too_many_filters",
            errors=[{"loc": ["query", "types"], "code": "too_many_filters"}],
        )
    if from_id == to_id:
        raise ValidationFailed(
            "Choose two different entities",
            code="same_endpoints",
            errors=[{"loc": ["query", "to_id"], "code": "same_endpoints"}],
        )
    try:
        async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
            assert ctx.workspace_id is not None
            ws = ctx.workspace_id
            await s.execute(text(TIMEOUT_SQL))
            await _endpoint_lifecycle(s, ws, from_id)
            await _endpoint_lifecycle(s, ws, to_id)
            types = await _resolve_type_keys(s, ws, type_keys)
            edges, cut_short = await _collect_adjacency(
                s, ws, from_id, to_id, max_length, types, as_of=as_of
            )
            found, over = _enumerate_paths(edges, from_id, to_id, max_length, limit)
            depth: dict[UUID, int] = {}
            for nodes_on, _ in found:
                for i, n in enumerate(nodes_on):
                    depth[n] = min(depth.get(n, i), i)
            ids = sorted(depth, key=lambda n: (depth[n], str(n)))
            rel_ids = sorted({r for _, rels in found for r in rels}, key=str)
            info = await _node_info(s, ws, ids) if ids else {}
            deg = await _degrees(s, ws, ids, types) if ids else {}
            collapse = await association_collapse(s, ws, ids)
            edge_rows = (
                (
                    await s.execute(
                        text(
                            "SELECT r.id, r.source_id, r.target_id, rt.key, rt.forward_label, "
                            "rt.inverse_label, rt.is_symmetric FROM relationship r "
                            "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
                            "AND rt.id = r.relationship_type_id "
                            "WHERE r.workspace_id = :ws AND r.id = ANY(CAST(:ids AS uuid[])) "
                            "ORDER BY r.id"
                        ),
                        {"ws": ws, "ids": rel_ids},
                    )
                )
                .mappings()
                .all()
                if rel_ids
                else []
            )
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled (statement_timeout)
            raise TraversalTimeout() from None
        raise
    return GraphPaths(
        from_id=from_id,
        to_id=to_id,
        max_length=max_length,
        paths=[GraphPath(node_ids=n, relationship_ids=r) for n, r in found],
        nodes=[
            _neighbourhood_node(
                info[n],
                depth=depth[n],
                degrees=deg.get(n, (0, 0)),
                hub_counts=True,
                collapse=collapse.get(n),
            )
            for n in ids
        ],
        edges=[_edge(e) for e in edge_rows],
        truncated=cut_short or over,
    )


LINKED_EVENTS_LIMIT = 5
LINKED_EVENTS_ALL_LIMIT = 500
EVENT_PARTICIPANTS_LIMIT = 20


async def linked_events(
    ctx: WorkspaceContext, node_id: UUID, *, all_events: bool = False
) -> LinkedEvents:
    """Active events linked to a node by a shown relationship, either direction."""
    return await _events(
        ctx, node_id, LINKED_EVENTS_ALL_LIMIT if all_events else LINKED_EVENTS_LIMIT
    )


async def workspace_events(ctx: WorkspaceContext) -> LinkedEvents:
    """Every active event of the workspace (up to 500), with the records each one involves."""
    return await _events(ctx, None, LINKED_EVENTS_ALL_LIMIT)


_LINKED_TO_NODE = f"""
    SELECT DISTINCT e.id, e.display_name, e.starts_on, e.is_important, e.event_channel_id,
        coalesce(e.event_status, 'planned') AS event_status
    FROM relationship r
    JOIN node e ON e.workspace_id = r.workspace_id
        AND e.id = CASE WHEN r.source_id = :id THEN r.target_id ELSE r.source_id END
    JOIN node_type et ON et.workspace_id = e.workspace_id
        AND et.id = e.node_type_id AND et.is_event
    WHERE r.workspace_id = :ws AND (r.source_id = :id OR r.target_id = :id)
        AND e.id <> :id AND e.lifecycle = 'active' AND {_SHOWN}
"""  # noqa: S608 - fixed fragments only
_ALL_EVENTS = """
    SELECT e.id, e.display_name, e.starts_on, e.is_important, e.event_channel_id,
        coalesce(e.event_status, 'planned') AS event_status
    FROM node e
    JOIN node_type et ON et.workspace_id = e.workspace_id
        AND et.id = e.node_type_id AND et.is_event
    WHERE e.workspace_id = :ws AND e.lifecycle = 'active'
"""


async def _events(ctx: WorkspaceContext, node_id: UUID | None, limit: int) -> LinkedEvents:
    ws = ctx.workspace_id
    assert ws is not None
    linked_sql = _LINKED_TO_NODE if node_id is not None else _ALL_EVENTS
    not_asked = "p.id <> :id AND " if node_id is not None else ""
    async with workspace_session(ws, ctx.user_id) as s:
        if node_id is not None:
            await fetch_node(s, ws, node_id)  # NotFound for foreign or missing nodes
        rows = (
            (
                await s.execute(
                    text(
                        f"""
                    WITH linked AS ({linked_sql}), ranked AS (
                        SELECT *, event_status = 'planned' AND starts_on >= current_date
                            AS upcoming
                        FROM linked
                    )
                    SELECT ranked.*, count(*) OVER () AS total,
                        (SELECT pv.value #>> '{{}}' FROM property_value pv
                            JOIN property_def pd ON pd.workspace_id = pv.workspace_id
                                AND pd.id = pv.property_def_id
                            WHERE pv.workspace_id = :ws AND pv.node_id = ranked.id
                                AND pd.key = 'description' AND pd.deprecated_at IS NULL
                                AND pv.lifecycle = 'active' AND pv.value_state = 'value'
                            ORDER BY pv.created_at DESC LIMIT 1) AS description
                    FROM ranked
                    ORDER BY upcoming DESC,
                        CASE WHEN upcoming THEN starts_on END ASC,
                        starts_on DESC NULLS LAST, id
                    LIMIT :limit
                    """  # noqa: S608 - fixed fragments only
                    ),
                    {"ws": ws, "limit": limit} | ({"id": node_id} if node_id is not None else {}),
                )
            )
            .mappings()
            .all()
        )
        people: dict[UUID, list[EventParticipant]] = {}
        if rows:
            linked = (
                (
                    await s.execute(
                        text(
                            f"""
                        SELECT DISTINCT ON (ev.id, p.id) ev.id AS event_id, p.id,
                            p.display_name, p.node_type_id
                        FROM unnest(CAST(:events AS uuid[])) AS ev(id)
                        JOIN relationship r ON r.workspace_id = :ws
                            AND (r.source_id = ev.id OR r.target_id = ev.id)
                        JOIN node p ON p.workspace_id = r.workspace_id
                            AND p.id = CASE WHEN r.source_id = ev.id THEN r.target_id
                                            ELSE r.source_id END
                        WHERE {not_asked}p.lifecycle = 'active' AND {_SHOWN}
                        ORDER BY ev.id, p.id
                        """  # noqa: S608 - fixed fragments only
                        ),
                        {"ws": ws, "events": [r["id"] for r in rows]}
                        | ({"id": node_id} if node_id is not None else {}),
                    )
                )
                .mappings()
                .all()
            )
            for p in sorted(linked, key=lambda p: p["display_name"].lower()):
                group = people.setdefault(p["event_id"], [])
                if len(group) < EVENT_PARTICIPANTS_LIMIT:
                    group.append(
                        EventParticipant(
                            id=p["id"],
                            display_name=p["display_name"],
                            node_type_id=p["node_type_id"],
                        )
                    )
    return LinkedEvents(
        items=[
            LinkedEvent(
                id=r["id"],
                display_name=r["display_name"],
                description=r["description"] or None,
                participants=people.get(r["id"], []),
                starts_on=r["starts_on"],
                event_status=r["event_status"],
                is_important=r["is_important"],
                event_channel_id=r["event_channel_id"],
                upcoming=bool(r["upcoming"]),
            )
            for r in rows
        ],
        total=int(rows[0]["total"]) if rows else 0,
    )
