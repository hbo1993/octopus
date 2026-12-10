"""Evidence (E01, plan M1.6 decision 5): supporting items attached to a claim of any kind.

One evidence item is linked to one claim through ``evidence_link`` (exclusive arcs, DATA_MODEL
D10). Rules shared by every caller (HTTP now, AI tools later):

* ``graph.attach_evidence`` (editor, ``direct_eligible``) creates one ``evidence`` row and one
  ``evidence_link`` row in the command's transaction. At least one of title, body and reference
  is required (``evidence_empty``); a ``link`` needs an ``http(s)`` reference (``invalid_url``).
  The target must be current (``claim_not_current`` / ``node_archived`` /
  ``relationship_archived``, from ``graph.claims``); missing and foreign IDs are ``NotFound``.
* Before reading the target it takes ``FOR KEY SHARE`` on the owning nodes in ID order (the
  node; a value's node; both endpoints of a relationship) and then on the relationship row. A
  node delete (``FOR UPDATE`` on the node) therefore either sees the new link in its
  fingerprint or runs after the attach. Attaching never bumps the target's version, so it never
  conflicts with an edit.
* Distribution: omitted = the target's current classification (its record, its type default
  and, for values and relationships, the owning or endpoint/context nodes' records). Task 3
  swaps in ``effective_distribution`` / ``floor_distribution``. An explicit ``standard`` is
  accepted: evidence only ever raises its target.
* Audit: ``target_ids = [claim, evidence, link]``, ``field_keys = ["evidence"]``. Evidence text
  and references are untrusted data and never reach the audit log.
* Reads (every member): a node's list holds its own links and those on its property values of
  every lifecycle (``target.lifecycle`` marks a previous value); a relationship's list its own
  links. Newest first, at most 200, with ``truncated``.
* Edit, detach and delete are deferred to the governed path (M1.12); the delete functions
  remove evidence that is left without a link (migration 0019).
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from typing import Any, ClassVar
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.claims import load_current_claim
from octopus.modules.graph.schemas import (
    IMPACT_EVIDENCE_LIMIT,
    ClaimRef,
    Distribution,
    EvidenceBody,
    EvidenceList,
    EvidenceOut,
    EvidenceReference,
    EvidenceSummary,
    EvidenceTarget,
    EvidenceTitle,
    SourceType,
    UserRef,
)
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed

__all__ = [
    "AttachEvidence",
    "SourceType",
    "evidence_counts",
    "fetch_evidence",
    "handle_attach_evidence",
    "list_evidence",
    "lock_owner_nodes",
    "node_evidence",
]

EVIDENCE_LIST_LIMIT = 200
EMPTY_MSG = "Give a title, a text or a reference."
URL_MSG = "A link must start with http:// or https://."


class AttachEvidence(Command):
    """Attach one new evidence item to a node, relationship or property value."""

    name: ClassVar[str] = "graph.attach_evidence"
    target: ClaimRef
    source_type: SourceType
    title: EvidenceTitle | None = None
    body: EvidenceBody | None = None
    reference: EvidenceReference | None = None
    observed_on: date | None = None
    distribution: Distribution | None = None


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


def _is_http_url(value: str) -> bool:
    lowered = value.lower()
    return lowered.startswith(("http://", "https://")) and len(lowered.split("://", 1)[1]) > 0


async def lock_owner_nodes(session: AsyncSession, ws: UUID, ref: ClaimRef) -> None:
    """``FOR KEY SHARE`` on the nodes owning ``ref`` (ID order), then on a relationship target.
    ``NotFound`` when the target or an owner is missing or foreign (indistinguishable)."""
    params = {"ws": ws, "id": ref.id}
    if ref.kind == "node":
        owners: list[UUID] = [ref.id]
    elif ref.kind == "property_value":
        node_id = (
            await session.execute(
                text("SELECT node_id FROM property_value WHERE workspace_id = :ws AND id = :id"),
                params,
            )
        ).scalar_one_or_none()
        if node_id is None:
            raise NotFound()
        owners = [node_id]
    else:
        row = (
            await session.execute(
                text(
                    "SELECT source_id, target_id FROM relationship "
                    "WHERE workspace_id = :ws AND id = :id"
                ),
                params,
            )
        ).one_or_none()
        if row is None:
            raise NotFound()
        owners = [row[0], row[1]]
    wanted = sorted(set(owners), key=str)
    locked = (
        await session.execute(
            text(
                "SELECT id FROM node WHERE workspace_id = :ws AND id = ANY(:ids) "
                "ORDER BY id FOR KEY SHARE"
            ),
            {"ws": ws, "ids": wanted},
        )
    ).scalars()
    if set(locked.all()) != set(wanted):
        raise NotFound()
    if ref.kind == "relationship":
        found = (
            await session.execute(
                text(
                    "SELECT 1 FROM relationship WHERE workspace_id = :ws AND id = :id FOR KEY SHARE"
                ),
                params,
            )
        ).scalar_one_or_none()
        if found is None:
            raise NotFound()


# The target's current classification (Task 3 replaces this with effective_distribution).
# GREATEST ignores NULL (no context node); the enum orders standard < internal_only.
_DEFAULT_SQL: dict[str, str] = {
    "node": (
        "SELECT GREATEST(n.distribution, nt.distribution_default)::text FROM node n "
        "JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
        "WHERE n.workspace_id = :ws AND n.id = :id"
    ),
    "property_value": (
        "SELECT GREATEST(pv.distribution, pd.distribution_default, n.distribution, "
        "nt.distribution_default)::text FROM property_value pv "
        "JOIN property_def pd ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
        "JOIN node n ON n.workspace_id = pv.workspace_id AND n.id = pv.node_id "
        "JOIN node_type nt ON nt.workspace_id = n.workspace_id AND nt.id = n.node_type_id "
        "WHERE pv.workspace_id = :ws AND pv.id = :id"
    ),
    "relationship": (
        "SELECT GREATEST(r.distribution, rt.distribution_default, s.distribution, "
        "t.distribution, c.distribution)::text FROM relationship r "
        "JOIN relationship_type rt ON rt.workspace_id = r.workspace_id "
        "AND rt.id = r.relationship_type_id "
        "JOIN node s ON s.workspace_id = r.workspace_id AND s.id = r.source_id "
        "JOIN node t ON t.workspace_id = r.workspace_id AND t.id = r.target_id "
        "LEFT JOIN node c ON c.workspace_id = r.workspace_id AND c.id = r.context_node_id "
        "WHERE r.workspace_id = :ws AND r.id = :id"
    ),
}


async def _default_distribution(session: AsyncSession, ws: UUID, ref: ClaimRef) -> str:
    value = (
        await session.execute(text(_DEFAULT_SQL[ref.kind]), {"ws": ws, "id": ref.id})
    ).scalar_one_or_none()
    if value is None:
        raise NotFound()
    return str(value)


# --- Reads ---------------------------------------------------------------------------------

_ARC: dict[str, str] = {
    "node": "node_id",
    "relationship": "relationship_id",
    "property_value": "property_value_id",
}

_SELECT = (
    "SELECT l.id AS link_id, e.id, e.source_type, e.title, e.body, e.reference, e.observed_on, "
    "e.distribution::text AS distribution, e.created_at, e.version, e.created_by, "
    "u.display_name AS author_name, "
    "CASE WHEN l.node_id IS NOT NULL THEN 'node' "
    "WHEN l.relationship_id IS NOT NULL THEN 'relationship' ELSE 'property_value' END AS kind, "
    "COALESCE(l.node_id, l.relationship_id, l.property_value_id) AS target_id, "
    "pd.key AS property_key, "
    "COALESCE(n.lifecycle, r.lifecycle, pv.lifecycle)::text AS target_lifecycle "
    "FROM evidence_link l "
    "JOIN evidence e ON e.workspace_id = l.workspace_id AND e.id = l.evidence_id "
    "JOIN user_account u ON u.id = e.created_by "
    "LEFT JOIN node n ON n.workspace_id = l.workspace_id AND n.id = l.node_id "
    "LEFT JOIN relationship r ON r.workspace_id = l.workspace_id AND r.id = l.relationship_id "
    "LEFT JOIN property_value pv ON pv.workspace_id = l.workspace_id "
    "AND pv.id = l.property_value_id "
    "LEFT JOIN property_def pd ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
    "WHERE l.workspace_id = :ws AND "
)
_ORDER = " ORDER BY l.created_at DESC, l.id DESC"

# Links on a node: its own, its property values' (every lifecycle) and, with ``:rels``, its
# incident relationships' (the delete impact).
_NODE_LINKS = (
    "(l.node_id = :id OR l.property_value_id IN (SELECT v.id FROM property_value v "
    "WHERE v.workspace_id = :ws AND v.node_id = :id) OR (:rels AND l.relationship_id IN "
    "(SELECT x.id FROM relationship x WHERE x.workspace_id = :ws "
    "AND (x.source_id = :id OR x.target_id = :id))))"
)


def _target(row: Any) -> EvidenceTarget:
    return EvidenceTarget(
        kind=row["kind"],
        id=row["target_id"],
        property_key=row["property_key"],
        lifecycle=row["target_lifecycle"],
    )


def _out(row: Any) -> EvidenceOut:
    return EvidenceOut(
        id=row["id"],
        link_id=row["link_id"],
        target=_target(row),
        source_type=row["source_type"],
        title=row["title"],
        body=row["body"],
        reference=row["reference"],
        observed_on=row["observed_on"],
        distribution=row["distribution"],
        author=UserRef(id=row["created_by"], display_name=row["author_name"]),
        created_at=row["created_at"],
        version=row["version"],
    )


async def _rows(
    session: AsyncSession, where: str, params: dict[str, Any], limit: int | None = None
) -> Sequence[Any]:
    sql = _SELECT + where + _ORDER + (f" LIMIT {int(limit)}" if limit is not None else "")
    return (await session.execute(text(sql), params)).mappings().all()


async def _owner_exists(session: AsyncSession, ws: UUID, owner: ClaimRef) -> bool:
    table = {"node": "node", "relationship": "relationship"}[owner.kind]
    found = (
        await session.execute(
            text(f"SELECT 1 FROM {table} WHERE workspace_id = :ws AND id = :id"),  # noqa: S608
            {"ws": ws, "id": owner.id},
        )
    ).scalar_one_or_none()
    return found is not None


async def fetch_evidence(session: AsyncSession, ws: UUID, owner: ClaimRef) -> EvidenceList:
    if owner.kind == "property_value" or not await _owner_exists(session, ws, owner):
        raise NotFound()
    params = {"ws": ws, "id": owner.id, "rels": False}
    where = _NODE_LINKS if owner.kind == "node" else "l.relationship_id = :id"
    rows = await _rows(session, where, params, limit=EVIDENCE_LIST_LIMIT + 1)
    return EvidenceList(
        items=[_out(r) for r in rows[:EVIDENCE_LIST_LIMIT]],
        truncated=len(rows) > EVIDENCE_LIST_LIMIT,
    )


async def list_evidence(ctx: WorkspaceContext, owner: ClaimRef) -> EvidenceList:
    """The evidence of a node (with its values') or a relationship; ``NotFound`` for a missing
    or foreign owner."""
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        return await fetch_evidence(s, _ws(ctx), owner)


async def node_evidence(
    session: AsyncSession, ws: UUID, node_id: UUID
) -> tuple[list[UUID], list[EvidenceSummary]]:
    """Every evidence link a node delete removes (the node's, its values' and its incident
    relationships'): all link IDs, and summaries of at most ``IMPACT_EVIDENCE_LIMIT``."""
    rows = await _rows(session, _NODE_LINKS, {"ws": ws, "id": node_id, "rels": True})
    summaries = [
        EvidenceSummary(
            id=r["id"], source_type=r["source_type"], title=r["title"], target=_target(r)
        )
        for r in rows[:IMPACT_EVIDENCE_LIMIT]
    ]
    return [r["link_id"] for r in rows], summaries


async def evidence_counts(
    session: AsyncSession, ws: UUID, refs: Sequence[ClaimRef]
) -> dict[ClaimRef, int]:
    """Linked evidence per claim, in one query; refs without links are absent (count 0)."""
    ids: dict[str, list[UUID]] = {kind: [] for kind in _ARC}
    for ref in refs:
        ids[ref.kind].append(ref.id)
    if not any(ids.values()):
        return {}
    rows = await session.execute(
        text(
            "SELECT node_id, relationship_id, property_value_id, count(*) AS n "
            "FROM evidence_link WHERE workspace_id = :ws AND ("
            "node_id = ANY(CAST(:n AS uuid[])) OR relationship_id = ANY(CAST(:r AS uuid[])) "
            "OR property_value_id = ANY(CAST(:p AS uuid[]))) "
            "GROUP BY node_id, relationship_id, property_value_id"
        ),
        {"ws": ws, "n": ids["node"], "r": ids["relationship"], "p": ids["property_value"]},
    )
    out: dict[ClaimRef, int] = {}
    for node_id, relationship_id, property_value_id, n in rows.all():
        if node_id is not None:
            out[ClaimRef(kind="node", id=node_id)] = n
        elif relationship_id is not None:
            out[ClaimRef(kind="relationship", id=relationship_id)] = n
        else:
            out[ClaimRef(kind="property_value", id=property_value_id)] = n
    return out


# --- Command -------------------------------------------------------------------------------


async def handle_attach_evidence(
    session: AsyncSession, ctx: WorkspaceContext, cmd: AttachEvidence
) -> CommandResult:
    ws = _ws(ctx)
    if cmd.title is None and cmd.body is None and cmd.reference is None:
        raise ValidationFailed(
            EMPTY_MSG,
            code="evidence_empty",
            errors=[{"loc": ["body"], "code": "evidence_empty", "msg": EMPTY_MSG}],
        )
    if cmd.source_type == "link" and (cmd.reference is None or not _is_http_url(cmd.reference)):
        raise ValidationFailed(
            URL_MSG,
            code="invalid_url",
            errors=[{"loc": ["body", "reference"], "code": "invalid_url", "msg": URL_MSG}],
        )
    await lock_owner_nodes(session, ws, cmd.target)
    await load_current_claim(session, ws, cmd.target)
    distribution = cmd.distribution or await _default_distribution(session, ws, cmd.target)
    evidence_id: UUID = (
        await session.execute(
            text(
                "INSERT INTO evidence (workspace_id, source_type, title, body, reference, "
                "observed_on, distribution, created_by) VALUES (:ws, :st, :title, :body, :ref, "
                ":obs, CAST(:dist AS distribution), :uid) RETURNING id"
            ),
            {
                "ws": ws,
                "st": cmd.source_type,
                "title": cmd.title,
                "body": cmd.body,
                "ref": cmd.reference,
                "obs": cmd.observed_on,
                "dist": distribution,
                "uid": ctx.user_id,
            },
        )
    ).scalar_one()
    link_id: UUID = (
        await session.execute(
            text(
                f"INSERT INTO evidence_link (workspace_id, evidence_id, {_ARC[cmd.target.kind]}, "  # noqa: S608
                "created_by) VALUES (:ws, :e, :t, :uid) RETURNING id"
            ),
            {"ws": ws, "e": evidence_id, "t": cmd.target.id, "uid": ctx.user_id},
        )
    ).scalar_one()
    [row] = await _rows(session, "l.id = :link", {"ws": ws, "link": link_id})
    return CommandResult(
        value=_out(row),
        target_ids=[cmd.target.id, evidence_id, link_id],
        field_keys=["evidence"],
    )
