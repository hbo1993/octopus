"""Supersede history (G12, plan M1.6 Task 4): what a node, relationship or value said before.

Rules shared by every caller (HTTP now, AI read tools later):

* Writers (``graph.commands``) append one ``claim_history`` row through
  ``graph.claims.record_history`` in the command's transaction, with the prior values read from
  the row they already hold ``FOR UPDATE``: a node rename (``prior = {"display_name"}``), a
  relationship edit (``prior`` = the changed ``validity`` and/or ``context_node_id``) and a
  relationship end (``ended``, ``prior = {"validity"}``). ``change_kind`` decides between
  ``superseded`` (the old claim carried evidence or a known date: it was a dated, supported
  assertion) and ``corrected`` (a plain fix). No-ops write nothing.
* Property values need no extra row: a superseded or archived (cleared) value row *is* the
  history; its ``updated_by`` / ``updated_at`` are the actor and time of the change.
* ``claim_history`` is append-only (the app role has SELECT and INSERT only) and cascades with
  its claim. Entries carry IDs, field keys and prior values; the audit log keeps keys only.
* Reads (every member): ``claim_history`` returns a node's entries (its own, its values' rows
  and dimension changes) or a relationship's, newest first, at most 200, with ``truncated``.
  Missing and foreign owners are ``NotFound``, identically.
"""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.schemas import (
    ClaimHistory,
    ClaimRef,
    HistoryEntry,
    HistoryTarget,
    UserRef,
)
from octopus.modules.graph.validity import ValidityCols, from_columns
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound

HISTORY_LIMIT = 200


def change_kind(
    *, has_evidence: bool, validity: ValidityCols | None
) -> Literal["superseded", "corrected"]:
    """``superseded`` when the old claim had evidence or a known bound; else ``corrected``."""
    if has_evidence:
        return "superseded"
    if validity is not None and "known" in (validity.valid_from_status, validity.valid_to_status):
        return "superseded"
    return "corrected"


def validity_json(row: Any) -> dict[str, Any]:
    """A row's stored validity columns as the API ``Validity`` JSON."""
    return from_columns(row).model_dump(mode="json", by_alias=True)


_HISTORY_SQL = (
    "SELECT h.created_at AS at, h.created_by AS actor_id, u.display_name AS actor_name, "
    "CASE WHEN h.node_id IS NOT NULL THEN 'node' WHEN h.relationship_id IS NOT NULL "
    "THEN 'relationship' ELSE 'property_value' END AS kind, "
    "COALESCE(h.node_id, h.relationship_id, h.property_value_id) AS target_id, "
    "pd.key AS property_key, h.change, h.field_keys, h.prior, h.note, h.id AS tie "
    "FROM claim_history h JOIN user_account u ON u.id = h.created_by "
    "LEFT JOIN property_value pv ON pv.workspace_id = h.workspace_id "
    "AND pv.id = h.property_value_id "
    "LEFT JOIN property_def pd ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
    "WHERE h.workspace_id = :ws AND "
)
_NODE_WHERE = (
    "(h.node_id = :id OR h.property_value_id IN (SELECT v.id FROM property_value v "
    "WHERE v.workspace_id = :ws AND v.node_id = :id))"
)
_VALUES_SQL = (
    "SELECT pv.updated_at AS at, pv.updated_by AS actor_id, u.display_name AS actor_name, "
    "pv.id AS target_id, pd.key AS property_key, pd.is_temporal, pv.lifecycle::text AS lifecycle, "
    "pv.superseded_by_id, pv.value_state, pv.value, pv.valid_from, pv.valid_from_precision, "
    "pv.valid_from_status, pv.valid_to, pv.valid_to_precision, pv.valid_to_status, pv.id AS tie "
    "FROM property_value pv JOIN user_account u ON u.id = pv.updated_by "
    "JOIN property_def pd ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
    "WHERE pv.workspace_id = :ws AND pv.node_id = :id AND pv.lifecycle <> 'active' "
    "ORDER BY pv.updated_at DESC, pv.id DESC LIMIT :lim"
)


async def _owner_exists(session: AsyncSession, ws: UUID, owner: ClaimRef) -> bool:
    table = {"node": "node", "relationship": "relationship"}[owner.kind]
    found = (
        await session.execute(
            text(f"SELECT 1 FROM {table} WHERE workspace_id = :ws AND id = :id"),  # noqa: S608
            {"ws": ws, "id": owner.id},
        )
    ).scalar_one_or_none()
    return found is not None


def _value_entry(r: Any) -> HistoryEntry:
    prior: dict[str, Any] = {"state": r["value_state"]}
    if r["value_state"] == "value":
        prior["value"] = r["value"]
    if r["is_temporal"]:
        prior["validity"] = validity_json(r)
    superseded = r["lifecycle"] == "superseded"
    return HistoryEntry(
        at=r["at"],
        actor=UserRef(id=r["actor_id"], display_name=r["actor_name"]),
        target=HistoryTarget(
            kind="property_value", id=r["target_id"], property_key=r["property_key"]
        ),
        change="superseded" if superseded else "cleared",
        field_keys=[r["property_key"]],
        prior=prior,
        successor_id=r["superseded_by_id"] if superseded else None,
        note=None,
    )


async def fetch_history(session: AsyncSession, ws: UUID, owner: ClaimRef) -> ClaimHistory:
    if owner.kind == "property_value" or not await _owner_exists(session, ws, owner):
        raise NotFound()
    params = {"ws": ws, "id": owner.id, "lim": HISTORY_LIMIT + 1}
    where = _NODE_WHERE if owner.kind == "node" else "h.relationship_id = :id"
    sql = _HISTORY_SQL + where + " ORDER BY h.created_at DESC, h.id DESC LIMIT :lim"
    rows = (await session.execute(text(sql), params)).mappings().all()
    entries: list[tuple[Any, str, HistoryEntry]] = [
        (
            r["at"],
            str(r["tie"]),
            HistoryEntry(
                at=r["at"],
                actor=UserRef(id=r["actor_id"], display_name=r["actor_name"]),
                target=HistoryTarget(
                    kind=r["kind"], id=r["target_id"], property_key=r["property_key"]
                ),
                change=r["change"],
                field_keys=list(r["field_keys"]),
                prior=r["prior"],
                successor_id=None,
                note=r["note"],
            ),
        )
        for r in rows
    ]
    if owner.kind == "node":
        values = (await session.execute(text(_VALUES_SQL), params)).mappings().all()
        entries += [(r["at"], str(r["tie"]), _value_entry(r)) for r in values]
    entries.sort(key=lambda e: (e[0], e[1]), reverse=True)
    items = [e[2] for e in entries[:HISTORY_LIMIT]]
    context_ids = {
        UUID(str(i.prior["context_node_id"])) for i in items if i.prior.get("context_node_id")
    }
    names: dict[UUID, str] = {}
    if context_ids:
        found = await session.execute(
            text(
                "SELECT id, display_name FROM node WHERE workspace_id = :ws "
                "AND id = ANY(CAST(:ids AS uuid[]))"
            ),
            {"ws": ws, "ids": sorted(context_ids)},
        )
        names = {row[0]: row[1] for row in found.all()}
    return ClaimHistory(items=items, truncated=len(entries) > HISTORY_LIMIT, names=names)


async def claim_history(ctx: WorkspaceContext, owner: ClaimRef) -> ClaimHistory:
    """The history of a node (with its values') or a relationship; ``NotFound`` for a missing
    or foreign owner."""
    if ctx.workspace_id is None:
        raise NotFound()
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        return await fetch_history(s, ctx.workspace_id, owner)
