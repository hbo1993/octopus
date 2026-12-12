"""Claims: one generic shape for every claim kind (plan M1.6 decisions 1-4).

A claim is a node, a relationship or a property value; its dimensions (claim type, origin,
verification, lifecycle, distribution, spec 5.3) stay as columns on its own table (DATA_MODEL
D4). Everything here is addressed by a ``ClaimRef(kind, id)``, so a new claim kind (badge
assignments, M1.7) adds a branch in ``_KINDS``/``claim_outs`` and nothing else.

Rules shared by every caller (HTTP now, AI tools later):

* ``check_claim_type``: ``assessment`` is never a claim type (422 ``assessment_not_allowed``);
  the DB CHECK ``claim_type <> 'assessment'`` stays the backstop.
* ``If-Match`` is the version of the claim's *owner*: the node for node and property-value
  claims, the relationship for relationship claims. ``lock_claim`` locks the owner ``FOR
  UPDATE`` first (version check), then the claim row (the same order as ``update_node``), then
  checks currency: a superseded or archived value is ``claim_not_current``; a value of an
  archived node, or an archived node, ``node_archived``; an archived relationship
  ``relationship_archived``. Missing and foreign IDs are ``NotFound``, identically.
* ``graph.update_claim`` changes ``claim_type`` / ``verification`` / ``distribution`` in place.
  ``verification: disputed`` needs a ``note`` (``note_required``). ``distribution`` is upgrade
  only: a downgrade is 403 ``DOWNGRADE_DETAIL`` for every role and origin, before any write. A
  real change writes one ``claim_history`` row (``dimension_change``, ``prior`` = the changed
  fields' old values, the note) and bumps the claim row's and the owner's versions. A no-op
  writes nothing (no audit, no history). Audit ``field_keys`` are keys only (``claim_type``,
  ``verification``, ``distribution``, ``note``), never values or the note text.
* ``ClaimOut.evidence_count`` comes from ``graph.evidence.evidence_counts``;
  ``effective_distribution`` / ``effective_reasons`` from ``graph.classification``.
* ``graph.reconfirm_claim`` refuses disputed claims. Otherwise it sets
  ``last_confirmed_at = now()`` and bumps versions; audited as ``last_confirmed_at``.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, ClassVar, Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.classification import check_no_downgrade, effective_distribution
from octopus.modules.graph.schemas import (
    ClaimChangeOut,
    ClaimKind,
    ClaimOut,
    ClaimRef,
    ClaimType,
    Distribution,
    HistoryChange,
    Note,
    Origin,
    Verification,
)
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict

__all__ = [
    "ClaimKind",
    "ClaimRef",
    "ClaimType",
    "HistoryChange",
    "LockedClaim",
    "Note",
    "Origin",
    "ReconfirmClaim",
    "UpdateClaim",
    "Verification",
    "bump_versions",
    "check_claim_type",
    "claim_outs",
    "handle_reconfirm_claim",
    "handle_update_claim",
    "load_current_claim",
    "lock_claim",
    "record_history",
]

ASSESSMENT_MSG = (
    "Assessments are recorded through the governed assessment feature, not as a claim type."
)
NOTE_REQUIRED_MSG = "Give a reason."


def check_claim_type(value: str, loc: list[str | int]) -> None:
    """``assessment`` is never accepted as a claim type (plan M1.6 decision 10)."""
    if value == "assessment":
        raise ValidationFailed(
            ASSESSMENT_MSG,
            code="assessment_not_allowed",
            errors=[{"loc": loc, "code": "assessment_not_allowed", "msg": ASSESSMENT_MSG}],
        )


@dataclass
class LockedClaim:
    ref: ClaimRef
    table: str
    row: dict[str, Any]  # claim columns + ``version``, ``lifecycle`` and ``owner_version``
    owner_table: Literal["node", "relationship"]
    owner_id: UUID


# Fixed table names per kind (never user input).
_TABLE: dict[str, str] = {
    "node": "node",
    "relationship": "relationship",
    "property_value": "property_value",
}
_CLAIM_COLS = (
    "c.id, c.claim_type::text AS claim_type, c.origin::text AS origin, "
    "c.verification::text AS verification, c.lifecycle::text AS lifecycle, "
    "c.distribution::text AS distribution, c.version, c.last_confirmed_at"
)


def _select_sql(kind: str, *, lock: bool) -> str:
    """The claim row (and, for a value, its node's lifecycle and version), optionally locked."""
    suffix = " FOR UPDATE OF c" if lock else ""
    if kind == "property_value":
        return (
            f"SELECT {_CLAIM_COLS}, c.node_id AS owner_id, n.version AS owner_version, "  # noqa: S608
            "n.lifecycle::text AS owner_lifecycle FROM property_value c "
            "JOIN node n ON n.workspace_id = c.workspace_id AND n.id = c.node_id "
            f"WHERE c.workspace_id = :ws AND c.id = :id{suffix}"
        )
    return (
        f"SELECT {_CLAIM_COLS}, c.id AS owner_id, c.version AS owner_version, "  # noqa: S608
        f"c.lifecycle::text AS owner_lifecycle FROM {_TABLE[kind]} c "
        f"WHERE c.workspace_id = :ws AND c.id = :id{suffix}"
    )


def _check_current(claim: LockedClaim) -> None:
    row = claim.row
    if claim.ref.kind == "relationship":
        if row["lifecycle"] == "archived":
            raise ValidationFailed("Relationship is archived", code="relationship_archived")
        return
    if row["owner_lifecycle"] == "archived":
        raise ValidationFailed("Node is archived", code="node_archived")
    if row["lifecycle"] != "active":
        raise ValidationFailed(
            "This value was replaced or cleared; reload to see the current value",
            code="claim_not_current",
        )


async def _fetch(session: AsyncSession, ws: UUID, ref: ClaimRef, *, lock: bool) -> LockedClaim:
    row = (
        (await session.execute(text(_select_sql(ref.kind, lock=lock)), {"ws": ws, "id": ref.id}))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return LockedClaim(
        ref=ref,
        table=_TABLE[ref.kind],
        row=dict(row),
        owner_table="relationship" if ref.kind == "relationship" else "node",
        owner_id=row["owner_id"],
    )


async def load_current_claim(session: AsyncSession, ws: UUID, ref: ClaimRef) -> LockedClaim:
    """The claim, without a lock or a version check; ``NotFound`` or a currency error."""
    claim = await _fetch(session, ws, ref, lock=False)
    _check_current(claim)
    return claim


async def lock_claim(
    session: AsyncSession, ws: UUID, ref: ClaimRef, expected_version: int
) -> LockedClaim:
    """Lock the owner ``FOR UPDATE`` and check its version, then lock the claim row, then check
    currency. A version conflict is reported before currency (Review Focus 3)."""
    if ref.kind == "property_value":
        owner_id = (
            await session.execute(
                text("SELECT node_id FROM property_value WHERE workspace_id = :ws AND id = :id"),
                {"ws": ws, "id": ref.id},
            )
        ).scalar_one_or_none()
        if owner_id is None:
            raise NotFound()
        owner_table = "node"
    else:
        owner_id, owner_table = ref.id, _TABLE[ref.kind]
    version = (
        await session.execute(
            text(
                f"SELECT version FROM {owner_table} "  # noqa: S608 - fixed table name
                "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
            ),
            {"ws": ws, "id": owner_id},
        )
    ).scalar_one_or_none()
    if version is None:
        raise NotFound()
    if version != expected_version:
        raise VersionConflict(current_version=version)
    claim = await _fetch(session, ws, ref, lock=True)
    _check_current(claim)
    return claim


async def bump_versions(session: AsyncSession, ws: UUID, claim: LockedClaim, uid: UUID) -> int:
    """Bump the claim row's version and (for a value) its node's; returns the owner's new
    version."""
    params = {"ws": ws, "uid": uid}
    claim_version: int = (
        await session.execute(
            text(
                f"UPDATE {claim.table} SET version = version + 1, updated_at = now(), "  # noqa: S608
                "updated_by = :uid WHERE workspace_id = :ws AND id = :id RETURNING version"
            ),
            params | {"id": claim.ref.id},
        )
    ).scalar_one()
    if claim.ref.kind != "property_value":
        return claim_version
    owner_version: int = (
        await session.execute(
            text(
                "UPDATE node SET version = version + 1, updated_at = now(), updated_by = :uid "
                "WHERE workspace_id = :ws AND id = :id RETURNING version"
            ),
            params | {"id": claim.owner_id},
        )
    ).scalar_one()
    return owner_version


_ARC: dict[str, str] = {
    "node": "node_id",
    "relationship": "relationship_id",
    "property_value": "property_value_id",
}


async def record_history(
    session: AsyncSession,
    ws: UUID,
    uid: UUID,
    ref: ClaimRef,
    *,
    change: HistoryChange,
    prior: dict[str, Any],
    field_keys: list[str],
    target_version: int,
    note: str | None = None,
) -> None:
    """Append one ``claim_history`` row (append-only: the app role has no UPDATE or DELETE)."""
    await session.execute(
        text(
            f"INSERT INTO claim_history (workspace_id, {_ARC[ref.kind]}, change, field_keys, "  # noqa: S608
            "prior, note, target_version, created_by) VALUES (:ws, :id, :change, "
            "CAST(:keys AS text[]), CAST(:prior AS jsonb), :note, :tv, :uid)"
        ),
        {
            "ws": ws,
            "id": ref.id,
            "change": change,
            "keys": field_keys,
            "prior": json.dumps(prior, default=str),
            "note": note,
            "tv": target_version,
            "uid": uid,
        },
    )


_COMPUTED = frozenset({"evidence_count", "effective_distribution", "effective_reasons"})


async def claim_outs(
    session: AsyncSession, ws: UUID, refs: Sequence[ClaimRef]
) -> dict[ClaimRef, ClaimOut]:
    """``ClaimOut`` for every found ref (one query per kind present, one evidence count and one
    ``effective_distribution`` call).
    The only builder of ``ClaimOut``; a missing or foreign ref is absent from the result."""
    # graph.evidence imports this module (ClaimRef, load_current_claim), so import it here.
    from octopus.modules.graph.evidence import evidence_counts

    out: dict[ClaimRef, ClaimOut] = {}
    counts = await evidence_counts(session, ws, refs)
    effective = await effective_distribution(session, ws, refs)
    by_kind: dict[ClaimKind, list[UUID]] = {}
    for ref in refs:
        by_kind.setdefault(ref.kind, []).append(ref.id)
    for kind, ids in sorted(by_kind.items()):
        rows = (
            (
                await session.execute(
                    text(
                        "SELECT c.id, c.claim_type::text AS claim_type, "  # noqa: S608
                        "c.origin::text AS origin, c.verification::text AS verification, "
                        "c.lifecycle::text AS lifecycle, c.distribution::text AS distribution, "
                        "c.asserted_by, u.display_name AS asserted_by_name, c.recorded_at, "
                        f"c.last_confirmed_at FROM {_TABLE[kind]} c "
                        "JOIN user_account u ON u.id = c.asserted_by "
                        "WHERE c.workspace_id = :ws AND c.id = ANY(CAST(:ids AS uuid[]))"
                    ),
                    {"ws": ws, "ids": ids},
                )
            )
            .mappings()
            .all()
        )
        for r in rows:
            ref = ClaimRef(kind=kind, id=r["id"])
            eff = effective[ref]
            out[ref] = ClaimOut.model_validate(
                {k: r[k] for k in ClaimOut.model_fields if k not in _COMPUTED}
                | {
                    "evidence_count": counts.get(ref, 0),
                    "effective_distribution": eff.distribution,
                    "effective_reasons": list(eff.reasons),
                }
            )
    return out


async def _change_out(
    session: AsyncSession, ws: UUID, ref: ClaimRef, owner_version: int
) -> ClaimChangeOut:
    claims = await claim_outs(session, ws, [ref])
    return ClaimChangeOut(claim=claims[ref], owner_version=owner_version)


# --- Commands ------------------------------------------------------------------------------


class UpdateClaim(Command):
    """Change claim type, verification and/or record distribution of an existing claim, in
    place. ``distribution`` is upgrade only: ``internal_only`` -> ``standard`` is 403 for every
    role and origin (the manual-only governance downgrade, M1.12)."""

    name: ClassVar[str] = "graph.update_claim"
    target: ClaimRef
    expected_version: int
    claim_type: ClaimType | None = None
    verification: Verification | None = None
    distribution: Distribution | None = None
    note: Note | None = None


class ReconfirmClaim(Command):
    """Assert that the claim still holds: ``last_confirmed_at = now()``."""

    name: ClassVar[str] = "graph.reconfirm_claim"
    target: ClaimRef
    expected_version: int


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


_DIMENSIONS = ("claim_type", "distribution", "verification")


async def handle_update_claim(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateClaim
) -> CommandResult:
    ws = _ws(ctx)
    if cmd.claim_type is None and cmd.verification is None and cmd.distribution is None:
        raise ValidationFailed(
            errors=[
                {
                    "loc": ["body"],
                    "code": "required",
                    "msg": "Give a claim type, a verification or a distribution.",
                }
            ]
        )
    if cmd.claim_type is not None:
        check_claim_type(cmd.claim_type, ["body", "claim_type"])
    if cmd.verification == "disputed" and cmd.note is None:
        raise ValidationFailed(
            NOTE_REQUIRED_MSG,
            code="note_required",
            errors=[{"loc": ["body", "note"], "code": "note_required", "msg": NOTE_REQUIRED_MSG}],
        )
    claim = await lock_claim(session, ws, cmd.target, cmd.expected_version)
    check_no_downgrade(claim.row["distribution"], cmd.distribution)
    wanted = {
        "claim_type": cmd.claim_type,
        "verification": cmd.verification,
        "distribution": cmd.distribution,
    }
    changed = sorted(k for k in _DIMENSIONS if wanted[k] is not None and wanted[k] != claim.row[k])
    if not changed:
        return CommandResult(
            value=await _change_out(session, ws, cmd.target, claim.row["owner_version"]),
            target_ids=[cmd.target.id],
            audit=False,
        )
    await session.execute(
        text(
            f"UPDATE {claim.table} SET "  # noqa: S608 - fixed table name
            "claim_type = COALESCE(CAST(:ct AS claim_type), claim_type), "
            "verification = COALESCE(CAST(:ver AS claim_verification), verification), "
            "distribution = COALESCE(CAST(:dist AS distribution), distribution) "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "ct": cmd.claim_type if "claim_type" in changed else None,
            "ver": cmd.verification if "verification" in changed else None,
            "dist": cmd.distribution if "distribution" in changed else None,
            "ws": ws,
            "id": cmd.target.id,
        },
    )
    await record_history(
        session,
        ws,
        ctx.user_id,
        cmd.target,
        change="dimension_change",
        prior={k: claim.row[k] for k in changed},
        field_keys=changed,
        target_version=claim.row["version"],
        note=cmd.note,
    )
    owner_version = await bump_versions(session, ws, claim, ctx.user_id)
    return CommandResult(
        value=await _change_out(session, ws, cmd.target, owner_version),
        target_ids=[cmd.target.id],
        field_keys=sorted([*changed, *(["note"] if cmd.note is not None else [])]),
    )


async def handle_reconfirm_claim(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ReconfirmClaim
) -> CommandResult:
    ws = _ws(ctx)
    claim = await lock_claim(session, ws, cmd.target, cmd.expected_version)
    if claim.row["verification"] == "disputed":
        raise ValidationFailed(
            "Resolve the dispute before reconfirming this claim", code="claim_disputed"
        )
    await session.execute(
        text(
            f"UPDATE {claim.table} SET last_confirmed_at = now() "  # noqa: S608 - fixed table name
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"ws": ws, "id": cmd.target.id},
    )
    owner_version = await bump_versions(session, ws, claim, ctx.user_id)
    return CommandResult(
        value=await _change_out(session, ws, cmd.target, owner_version),
        target_ids=[cmd.target.id],
        field_keys=["last_confirmed_at"],
    )
