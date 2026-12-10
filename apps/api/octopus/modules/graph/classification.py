"""Effective classification (SEC04, ADR-0002, plan M1.6 decisions 6-8): the one implementation.

``effective_distribution`` is the only place the effective distribution of a claim is computed.
Every read that returns a ``ClaimOut`` calls it (through ``claim_outs``); the M2 AI read tools
and M4 egress call it too, so an AI output that uses a claim inherits its classification from
here. It is a pure read: typed input (``ClaimRef``), typed output (``Effective``), workspace
scoped, and a foreign or missing ref is simply absent from the result.

Rules (``internal_only`` wins; ``ev(x)`` = the most restrictive evidence linked to ``x``):

* node base = max(record, node type default, ``ev(node)``);
* node = max(node base, the node base of every display-slot participant of an association
  node, through participant relationships of any lifecycle);
* property value = max(record, property definition default, ``ev(value)``, owning node);
* relationship = max(record, relationship type default, ``ev(relationship)``, source node,
  target node, context node).

Containers fold upward only: a node is never raised by its values or relationships.

``Effective.reasons`` lists every Internal Only source, in ``EffectiveReason`` order; it is
empty exactly when the result is ``standard``.

Record distribution rules shared by every command:

* ``floor_distribution`` is the single rule for every *new* row (node, relationship, property
  value, evidence): omitted = max(type default, ``derived_from``); an explicit value below
  ``derived_from`` is 422 ``distribution_below_source``, below the type default 422
  ``distribution_below_default``.
* ``check_no_downgrade``: ``internal_only`` -> ``standard`` on an existing record is 403
  ``forbidden_action`` (``DOWNGRADE_DETAIL``) for every role and origin. The downgrade is the
  manual-only administrator governance command (M1.12) and never an AI tool.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Final
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.graph.schemas import ClaimRef, Distribution, EffectiveReason
from octopus.platform.errors import ForbiddenAction, ValidationFailed

__all__ = [
    "DOWNGRADE_DETAIL",
    "RANK",
    "Effective",
    "EffectiveReason",
    "check_no_downgrade",
    "effective_distribution",
    "floor_distribution",
    "max_distribution",
]

_REASON_ORDER: Final[tuple[EffectiveReason, ...]] = (
    "record",
    "type_default",
    "evidence",
    "owner",
    "endpoint",
    "context",
    "participant",
)
RANK: Final[dict[str, int]] = {"standard": 0, "internal_only": 1}

DOWNGRADE_DETAIL = (
    "Downgrading Internal Only is an administrator governance action "
    "(governance.downgrade_distribution), not an entity edit"
)
BELOW_DEFAULT_MSG = "This type defaults to Internal Only."
BELOW_SOURCE_MSG = "This content comes from Internal Only material, so it stays Internal Only."


@dataclass(frozen=True)
class Effective:
    distribution: Distribution
    reasons: tuple[EffectiveReason, ...]


def max_distribution(values: Iterable[Distribution | str | None]) -> Distribution:
    """The most restrictive of ``values`` (``None`` = no source); ``standard`` when empty."""
    return "internal_only" if any(v == "internal_only" for v in values) else "standard"


def floor_distribution(
    requested: Distribution | None,
    *,
    type_default: Distribution,
    derived_from: Distribution,
    loc: list[str | int],
) -> Distribution:
    """The distribution of a new row (plan M1.6 decision 8). ``None`` = the most restrictive of
    the type default and the source (``derived_from``, server-set only); an explicit value below
    either is refused, so derived content can never be laundered to Standard."""
    if requested is None:
        return max_distribution((type_default, derived_from))
    if RANK[requested] < RANK[derived_from]:
        raise ValidationFailed(
            BELOW_SOURCE_MSG,
            code="distribution_below_source",
            errors=[{"loc": loc, "code": "distribution_below_source", "msg": BELOW_SOURCE_MSG}],
        )
    if RANK[requested] < RANK[type_default]:
        raise ValidationFailed(
            errors=[{"loc": loc, "code": "distribution_below_default", "msg": BELOW_DEFAULT_MSG}]
        )
    return requested


def check_no_downgrade(current: str, wanted: str | None) -> None:
    """``internal_only`` -> ``standard`` is 403 for every role and origin (until M1.12)."""
    if wanted is not None and RANK[wanted] < RANK[current]:
        raise ForbiddenAction(DOWNGRADE_DETAIL)


def _effective(sources: dict[EffectiveReason, Any]) -> Effective:
    reasons: tuple[EffectiveReason, ...] = tuple(
        r for r in _REASON_ORDER if sources.get(r) == "internal_only"
    )
    return Effective("internal_only" if reasons else "standard", reasons)


# ``ev(x)``: the most restrictive linked evidence (NULL = none). max() and GREATEST() order the
# ``distribution`` enum as declared, so ``internal_only`` is the maximum.
_EV = (
    "(SELECT max(e.distribution) FROM evidence_link l JOIN evidence e "
    "ON e.workspace_id = l.workspace_id AND e.id = l.evidence_id "
    "WHERE l.workspace_id = {alias}.workspace_id AND l.{arc} = {alias}.id)"
)

_VALUES_SQL = text(
    "SELECT pv.id, pv.node_id, pv.distribution::text AS record, "  # noqa: S608 - fixed literals
    "pd.distribution_default::text AS type_default, "
    f"{_EV.format(alias='pv', arc='property_value_id')}::text AS evidence "
    "FROM property_value pv JOIN property_def pd "
    "ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
    "WHERE pv.workspace_id = :ws AND pv.id = ANY(CAST(:ids AS uuid[]))"
)
_RELATIONSHIPS_SQL = text(
    "SELECT r.id, r.source_id, r.target_id, r.context_node_id, "  # noqa: S608 - fixed literals
    "r.distribution::text AS record, rt.distribution_default::text AS type_default, "
    f"{_EV.format(alias='r', arc='relationship_id')}::text AS evidence "
    "FROM relationship r JOIN relationship_type rt "
    "ON rt.workspace_id = r.workspace_id AND rt.id = r.relationship_type_id "
    "WHERE r.workspace_id = :ws AND r.id = ANY(CAST(:ids AS uuid[]))"
)
# Node base per node, plus the max node base of its display-slot participants (participant
# relationships of any lifecycle, so archiving a participant edge never sheds it).
_NODES_SQL = text(
    "SELECT n.id, n.distribution::text AS record, "  # noqa: S608 - fixed literals
    "nt.distribution_default::text AS type_default, "
    f"{_EV.format(alias='n', arc='node_id')}::text AS evidence, "
    "(SELECT max(GREATEST(p.distribution, pt.distribution_default, "
    f"{_EV.format(alias='p', arc='node_id')}))::text "
    "FROM relationship pr "
    "JOIN association_participant_def d ON d.workspace_id = pr.workspace_id "
    "AND d.node_type_id = n.node_type_id AND d.relationship_type_id = pr.relationship_type_id "
    "AND d.display_slot IS NOT NULL "
    "JOIN node p ON p.workspace_id = pr.workspace_id AND p.id = pr.target_id "
    "JOIN node_type pt ON pt.workspace_id = p.workspace_id AND pt.id = p.node_type_id "
    "WHERE pr.workspace_id = n.workspace_id AND pr.source_id = n.id) AS participant "
    "FROM node n JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
    "WHERE n.workspace_id = :ws AND n.id = ANY(CAST(:ids AS uuid[]))"
)


async def effective_distribution(
    session: AsyncSession, ws: UUID, refs: Iterable[ClaimRef]
) -> dict[ClaimRef, Effective]:
    """The effective distribution, with reasons, of every found ref (at most three queries:
    values, relationships, then every node they need). A foreign or missing ref is absent;
    callers must never emit an absent ref."""
    wanted = list(dict.fromkeys(refs))
    ids: dict[str, list[UUID]] = {"node": [], "relationship": [], "property_value": []}
    for ref in wanted:
        ids[ref.kind].append(ref.id)

    values: list[Any] = []
    if ids["property_value"]:
        values = list(
            (await session.execute(_VALUES_SQL, {"ws": ws, "ids": ids["property_value"]}))
            .mappings()
            .all()
        )
    rels: list[Any] = []
    if ids["relationship"]:
        rels = list(
            (await session.execute(_RELATIONSHIPS_SQL, {"ws": ws, "ids": ids["relationship"]}))
            .mappings()
            .all()
        )
    node_ids = {
        *ids["node"],
        *(v["node_id"] for v in values),
        *(r["source_id"] for r in rels),
        *(r["target_id"] for r in rels),
        *(r["context_node_id"] for r in rels if r["context_node_id"] is not None),
    }
    nodes: dict[UUID, Effective] = {}
    if node_ids:
        rows = (await session.execute(_NODES_SQL, {"ws": ws, "ids": list(node_ids)})).mappings()
        for n in rows:
            nodes[n["id"]] = _effective(
                {
                    "record": n["record"],
                    "type_default": n["type_default"],
                    "evidence": n["evidence"],
                    "participant": n["participant"],
                }
            )

    def node_dist(node_id: UUID | None) -> Distribution | None:
        found = nodes.get(node_id) if node_id is not None else None
        return found.distribution if found is not None else None

    out: dict[ClaimRef, Effective] = {}
    for ref in wanted:
        if ref.kind == "node" and ref.id in nodes:
            out[ref] = nodes[ref.id]
    for v in values:
        out[ClaimRef(kind="property_value", id=v["id"])] = _effective(
            {
                "record": v["record"],
                "type_default": v["type_default"],
                "evidence": v["evidence"],
                "owner": node_dist(v["node_id"]),
            }
        )
    for r in rels:
        out[ClaimRef(kind="relationship", id=r["id"])] = _effective(
            {
                "record": r["record"],
                "type_default": r["type_default"],
                "evidence": r["evidence"],
                "endpoint": max_distribution(
                    (node_dist(r["source_id"]), node_dist(r["target_id"]))
                ),
                "context": node_dist(r["context_node_id"]),
            }
        )
    return out
