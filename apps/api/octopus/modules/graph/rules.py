"""Relationship rules (plan M1.4 decisions 7 and 8): one server-side checker for every write path.

``graph.create_relationship``, ``graph.update_relationship``, ``graph.restore_relationship``
and the ``graph.restore_node`` cascade (and, later, association create, imports and Change Sets)
all go through:

1. ``load_rules`` (the relationship type ``FOR SHARE``);
2. ``lock_nodes`` (endpoints and context ``FOR SHARE`` in ``id`` order, before any advisory lock,
   so a concurrent node archive/restore/delete is either fully seen or fully waited for);
3. ``lock_relationship_anchors`` once with every item: ``pg_advisory_xact_lock`` on the sorted,
   de-duplicated keys ``ws:type:low:high`` (the pair), ``ws:type:src:<id>`` (when
   ``max_per_source`` is set) and ``ws:type:tgt:<id>`` (when ``max_per_target`` is set). Two
   writers on one anchor serialize; whichever goes second sees the first's committed row (READ
   COMMITTED). A lost race that still deadlocks becomes 409 in ``dispatch()``;
4. ``check_relationship_rules`` per item in ``id`` order.

Checks, in order: endpoint types (``endpoint_not_allowed``), self-loop
(``self_loop_not_allowed``), context (``context_not_allowed`` at ``["body","context_node_id"]``;
a newly set context must be active, ``node_archived``), cardinality (``cardinality_violation``
with ``conflicting_ids``, ``scope``, ``side``, ``max``) and duplicates (``duplicate_relationship``
with ``conflicting_ids`` under ``reject_overlapping``).

The conflicting set (DATA_MODEL section 6.3) is: same type and anchor, ``lifecycle='active'``,
the row itself excluded; ``per_active_period`` adds overlapping validity; ``per_context_node``
adds the same context (``NULL`` is its own bucket) and overlap. ``global`` counts ended rows too:
they are still active claims. Unknown bounds are infinite, so they always overlap. A duplicate is
the same type, the same (canonical) endpoints, the same context and overlapping validity.

Lock order, everywhere: the relationship row ``FOR UPDATE`` (when the command targets one), then
the node rows, then the advisory anchors. A rare deadlock against ``archive_node`` or
``delete_node`` (which lock nodes first) is detected by PostgreSQL and surfaces as 409
``version_conflict`` in ``dispatch()``.

Archived relationship types are the caller's concern: create and an individual restore refuse
them; the node-restore cascade and corrections do not (no new instance is made).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.graph.validity import ValidityCols, range_bounds
from octopus.platform.errors import NotFound, ValidationFailed

CardinalityScope = Literal["global", "per_active_period", "per_context_node"]
DuplicatePolicy = Literal["allow", "flag_overlapping", "reject_overlapping"]
CONFLICT_LIMIT = 10


@dataclass(frozen=True)
class RelTypeRules:
    id: UUID
    key: str
    forward_label: str
    is_symmetric: bool
    source_types: frozenset[UUID] | None  # None = any node type
    target_types: frozenset[UUID] | None
    context_types: frozenset[UUID] | None  # None = context not allowed
    allow_self_loop: bool
    is_acyclic: bool
    is_ownership: bool
    max_per_source: int | None  # None = unbounded
    max_per_target: int | None
    cardinality_scope: CardinalityScope
    duplicate_policy: DuplicatePolicy
    archived: bool


@dataclass(frozen=True)
class Candidate:
    """A relationship as it would be stored: canonical endpoints (see ``canonical``)."""

    source_id: UUID
    target_id: UUID
    context_node_id: UUID | None
    validity: ValidityCols


def _ids(value: Any) -> frozenset[UUID] | None:
    return None if value is None else frozenset(value)


async def load_rules(
    session: AsyncSession, ws: UUID, *, key: str | None = None, type_id: UUID | None = None
) -> RelTypeRules:
    """The relationship type by key or ID, locked ``FOR SHARE``; ``NotFound`` when absent."""
    if (key is None) == (type_id is None):
        raise ValueError("pass exactly one of key and type_id")
    row = (
        (
            await session.execute(
                text(
                    "SELECT id, key, forward_label, is_symmetric, source_types, target_types, "
                    "context_types, allow_self_loop, is_acyclic, is_ownership, max_per_source, "
                    "max_per_target, "
                    "cardinality_scope, duplicate_policy, archived_at IS NOT NULL AS archived "
                    "FROM relationship_type WHERE workspace_id = :ws "
                    "AND (key = CAST(:k AS text) OR id = CAST(:id AS uuid)) FOR SHARE"
                ),
                {"ws": ws, "k": key, "id": type_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return RelTypeRules(
        id=row["id"],
        key=row["key"],
        forward_label=row["forward_label"],
        is_symmetric=row["is_symmetric"],
        source_types=_ids(row["source_types"]),
        target_types=_ids(row["target_types"]),
        context_types=_ids(row["context_types"]),
        allow_self_loop=row["allow_self_loop"],
        is_acyclic=row["is_acyclic"],
        is_ownership=row["is_ownership"],
        max_per_source=row["max_per_source"],
        max_per_target=row["max_per_target"],
        cardinality_scope=row["cardinality_scope"],
        duplicate_policy=row["duplicate_policy"],
        archived=row["archived"],
    )


def canonical(rt: RelTypeRules, source: UUID, target: UUID) -> tuple[UUID, UUID]:
    """Symmetric relationships are stored once with ``source_id < target_id`` (as text)."""
    if rt.is_symmetric and str(source) > str(target):
        return target, source
    return source, target


async def lock_nodes(
    session: AsyncSession, ws: UUID, ids: Sequence[UUID | None]
) -> Mapping[UUID, Mapping[Any, Any]]:
    """The given nodes ``FOR SHARE`` in ``id`` order; ``NotFound`` if any is missing or foreign
    (indistinguishable)."""
    wanted = sorted({i for i in ids if i is not None}, key=str)
    rows = (
        (
            await session.execute(
                text(
                    "SELECT id, node_type_id, lifecycle FROM node "
                    "WHERE workspace_id = :ws AND id = ANY(:ids) ORDER BY id FOR SHARE"
                ),
                {"ws": ws, "ids": wanted},
            )
        )
        .mappings()
        .all()
    )
    found = {r["id"]: r for r in rows}
    if set(found) != set(wanted):
        raise NotFound()
    return found


def anchor_key(ws: UUID | str, rt_id: UUID | str, kind: str, *ids: UUID | str) -> str:
    """One advisory anchor key: ``pair`` (two node IDs, either order), ``src`` or ``tgt``."""
    if kind == "pair":
        low, high = sorted(str(i) for i in ids)
        return f"{ws}:{rt_id}:{low}:{high}"
    return f"{ws}:{rt_id}:{kind}:{ids[0]}"


def _anchor_keys(ws: UUID, rt: RelTypeRules, c: Candidate) -> set[str]:
    keys = {anchor_key(ws, rt.id, "pair", c.source_id, c.target_id)}
    if rt.max_per_source is not None:
        keys.add(anchor_key(ws, rt.id, "src", c.source_id))
    if rt.max_per_target is not None:
        keys.add(anchor_key(ws, rt.id, "tgt", c.target_id))
    if rt.is_acyclic:
        # One lock per acyclic type: a cycle can span any nodes, so links of the type serialise.
        keys.add(anchor_key(ws, rt.id, "acyclic", "all"))
    return keys


async def lock_relationship_anchors(
    session: AsyncSession, ws: UUID, items: Sequence[tuple[RelTypeRules, Candidate]]
) -> None:
    """Take every anchor lock of ``items`` once, in sorted key order (no lock-order cycles)."""
    keys: set[str] = set()
    for rt, c in items:
        keys |= _anchor_keys(ws, rt, c)
    for key in sorted(keys):
        await session.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key}
        )


def _endpoint_error(field: str) -> ValidationFailed:
    return ValidationFailed(
        "Node type is not allowed for this relationship type",
        code="endpoint_not_allowed",
        errors=[{"loc": ["body", field], "code": "endpoint_not_allowed"}],
    )


def _context_error() -> ValidationFailed:
    msg = "This relationship type does not take this entity as its context."
    return ValidationFailed(
        msg,
        code="context_not_allowed",
        errors=[{"loc": ["body", "context_node_id"], "code": "context_not_allowed", "msg": msg}],
    )


# Fixed literals only: ``{anchor}`` is "source_id" or "target_id".
_CONFLICTS_SQL = (
    "SELECT id FROM relationship WHERE workspace_id = :ws AND relationship_type_id = :rt "
    "AND {anchor} = :a AND lifecycle = 'active' "
    "AND (CAST(:ex AS uuid) IS NULL OR id <> CAST(:ex AS uuid)) "
    "AND (CAST(:scope AS text) = 'global' "
    "OR validity && daterange(CAST(:lo AS date), CAST(:hi AS date), '[)')) "
    "AND (CAST(:scope AS text) <> 'per_context_node' "
    "OR context_node_id IS NOT DISTINCT FROM CAST(:ctx AS uuid)) "
    "ORDER BY id LIMIT :lim"
)
_DUPLICATES_SQL = text(
    "SELECT id FROM relationship WHERE workspace_id = :ws AND relationship_type_id = :rt "
    "AND source_id = :s AND target_id = :t "
    "AND context_node_id IS NOT DISTINCT FROM CAST(:ctx AS uuid) AND lifecycle = 'active' "
    "AND (CAST(:ex AS uuid) IS NULL OR id <> CAST(:ex AS uuid)) "
    "AND validity && daterange(CAST(:lo AS date), CAST(:hi AS date), '[)') "
    "ORDER BY id LIMIT :lim"
)


async def overlapping_relationship_ids(
    session: AsyncSession,
    ws: UUID,
    rt: RelTypeRules,
    candidate: Candidate,
    *,
    exclude: UUID | None = None,
) -> list[UUID]:
    lo, hi = range_bounds(candidate.validity)
    rows = await session.execute(
        _DUPLICATES_SQL,
        {
            "ws": ws,
            "rt": rt.id,
            "s": candidate.source_id,
            "t": candidate.target_id,
            "ctx": candidate.context_node_id,
            "ex": exclude,
            "lo": lo,
            "hi": hi,
            "lim": CONFLICT_LIMIT,
        },
    )
    return [row[0] for row in rows.all()]


async def check_relationship_rules(
    session: AsyncSession,
    ws: UUID,
    rt: RelTypeRules,
    c: Candidate,
    *,
    exclude: UUID | None = None,
    context_is_new: bool = True,
) -> None:
    """Validate one candidate against its type's rules (see the module docstring).

    ``exclude`` is the relationship itself (update, restore). ``context_is_new=False`` keeps an
    unchanged context that was archived meanwhile (archiving a context node leaves existing
    references). Call after ``lock_relationship_anchors``; raises on the first violation."""
    nodes = await lock_nodes(session, ws, [c.source_id, c.target_id, c.context_node_id])
    if nodes[c.source_id]["lifecycle"] != "active" or nodes[c.target_id]["lifecycle"] != "active":
        raise ValidationFailed("Node is archived", code="node_archived")
    if rt.source_types is not None and nodes[c.source_id]["node_type_id"] not in rt.source_types:
        raise _endpoint_error("source_id")
    if rt.target_types is not None and nodes[c.target_id]["node_type_id"] not in rt.target_types:
        raise _endpoint_error("target_id")
    if c.source_id == c.target_id and not rt.allow_self_loop:
        raise ValidationFailed(
            "This relationship type does not allow self-loops", code="self_loop_not_allowed"
        )
    if rt.is_acyclic and await _closes_cycle(session, ws, rt, c, exclude):
        raise ValidationFailed(
            f'This "{rt.forward_label}" link would create a cycle', code="cycle_not_allowed"
        )
    if c.context_node_id is not None:
        context = nodes[c.context_node_id]
        if rt.context_types is None or context["node_type_id"] not in rt.context_types:
            raise _context_error()
        if context_is_new and context["lifecycle"] != "active":
            raise ValidationFailed("Node is archived", code="node_archived")

    lo, hi = range_bounds(c.validity)
    params: dict[str, Any] = {
        "ws": ws,
        "rt": rt.id,
        "ex": exclude,
        "ctx": c.context_node_id,
        "lo": lo,
        "hi": hi,
    }
    for side, limit, anchor, anchor_id in (
        ("source", rt.max_per_source, "source_id", c.source_id),
        ("target", rt.max_per_target, "target_id", c.target_id),
    ):
        if limit is None:
            continue
        rows = await session.execute(
            text(_CONFLICTS_SQL.format(anchor=anchor)),
            params
            | {"a": anchor_id, "scope": rt.cardinality_scope, "lim": max(limit, CONFLICT_LIMIT)},
        )
        conflicting = [r[0] for r in rows.all()]
        if len(conflicting) >= limit:
            raise ValidationFailed(
                f"At most {limit} active relationship(s) of this type per {side} "
                f"({rt.cardinality_scope.replace('_', ' ')})",
                code="cardinality_violation",
                conflicting_ids=[str(i) for i in conflicting[:CONFLICT_LIMIT]],
                scope=rt.cardinality_scope,
                side=side,
                max=limit,
            )
    if rt.duplicate_policy == "reject_overlapping":
        duplicates = await overlapping_relationship_ids(session, ws, rt, c, exclude=exclude)
        if duplicates:
            raise duplicate_error(duplicates)


async def check_new_link_kinds(
    session: AsyncSession, ws: UUID, rt: RelTypeRules, c: Candidate
) -> None:
    """A new link (create, or endpoints changed) between an event or milestone and a record
    whose type has "Can have events" / "Can have milestones" off is refused. Links between
    events and milestones always pass, and so does a milestone's owner link. Existing links are
    never re-checked (restore, validity or context corrections)."""
    rows = (
        (
            await session.execute(
                text(
                    "SELECT n.id, t.label, t.is_event, t.is_milestone, t.can_have_events, "
                    "t.can_have_milestones FROM node n JOIN node_type t "
                    "ON t.workspace_id = n.workspace_id AND t.id = n.node_type_id "
                    "WHERE n.workspace_id = :ws AND n.id = ANY(:ids)"
                ),
                {"ws": ws, "ids": [c.source_id, c.target_id]},
            )
        )
        .mappings()
        .all()
    )
    found = {r["id"]: r for r in rows}
    if c.source_id not in found or c.target_id not in found:
        raise NotFound()
    a, b = found[c.source_id], found[c.target_id]
    for one, other in ((a, b), (b, a)):
        if other["is_event"] or other["is_milestone"]:
            continue
        if one["is_event"] and not other["can_have_events"]:
            msg = f"{other['label']} can't have events linked. Turn on Can have events for it."
            raise ValidationFailed(msg, code="events_not_allowed")
        if one["is_milestone"] and not other["can_have_milestones"] and not rt.is_ownership:
            msg = (
                f"{other['label']} can't have milestones linked. "
                "Turn on Can have milestones for it."
            )
            raise ValidationFailed(msg, code="milestones_not_allowed")


# Is the candidate's source already reachable from its target through active links of the type?
_REACHES_SQL = text("""
    WITH RECURSIVE reach(id) AS (
        SELECT CAST(:start AS uuid)
        UNION
        SELECT r.target_id FROM relationship r JOIN reach ON r.source_id = reach.id
        WHERE r.workspace_id = :ws AND r.relationship_type_id = :rt AND r.lifecycle = 'active'
          AND (CAST(:ex AS uuid) IS NULL OR r.id <> CAST(:ex AS uuid))
    )
    SELECT EXISTS (SELECT 1 FROM reach WHERE id = :goal)
""")


async def _closes_cycle(
    session: AsyncSession, ws: UUID, rt: RelTypeRules, c: Candidate, exclude: UUID | None
) -> bool:
    if c.source_id == c.target_id:
        return True
    params = {"ws": ws, "rt": rt.id, "ex": exclude, "start": c.target_id, "goal": c.source_id}
    return bool((await session.execute(_REACHES_SQL, params)).scalar())


def duplicate_error(ids: Sequence[UUID]) -> ValidationFailed:
    return ValidationFailed(
        "An overlapping relationship of this type already exists between these nodes",
        code="duplicate_relationship",
        conflicting_ids=[str(i) for i in ids],
    )
