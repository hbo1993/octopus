"""``graph.merge_nodes``: fold a duplicate record into the record that is kept (manual only).

One command, one transaction, composed of the existing node and relationship commands so their
validation applies (no raw graph writes):

1. both nodes are locked ``FOR UPDATE`` in ``id`` order and version-checked; they must be
   different, active and of one node type (else 422 ``cannot_merge``);
2. the duplicate is archived with the existing cascade (its active relationships are archived
   in its batch; nothing is deleted, so restoring it brings everything back);
3. the kept record is updated with ``graph.update_node`` semantics: the duplicate's display name
   and aliases become aliases (deduplicated by name key, up to the alias limit); each property
   the kept record has no answer for (unknown) takes the duplicate's answer when it still
   validates; group values are added only in categories that apply to the type and where the
   kept record holds no value; power / interest is copied when the kept record has none;
4. each relationship archived in step 2 is re-created on the kept record with the same type,
   direction, context, validity and claim type / verification, through the shared relationship
   rules. Skipped: links that would join the kept record to itself, links whose type or context
   was archived, and links for which an equivalent active one already exists.

Audit: one ``graph.merge_nodes`` event with both node IDs, the created and archived relationship
IDs and field keys only. Octopilot has no tool for this command (``manual_only``).
"""

from __future__ import annotations

from typing import Any, ClassVar
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.commands import (
    ArchiveNode,
    CreateRelationship,
    UpdateNode,
    handle_archive_node,
    handle_create_relationship,
    handle_update_node,
)
from octopus.modules.graph.rules import (
    Candidate,
    canonical,
    load_rules,
    overlapping_relationship_ids,
)
from octopus.modules.graph.schemas import MAX_ALIASES, ClaimIn
from octopus.modules.graph.validity import VALIDITY_FIELDS, cols_of, from_columns
from octopus.modules.ontology.compiler import get_compiled
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict


class MergeNodes(Command):
    """Merge ``duplicate_id`` into ``kept_id``. ``None`` versions skip the client's version check
    (the rows are still locked and read at their current version)."""

    name: ClassVar[str] = "graph.merge_nodes"
    duplicate_id: UUID
    kept_id: UUID
    duplicate_version: int | None = None
    kept_version: int | None = None


def _cols(alias: str) -> str:
    return ", ".join(f"{alias}.{c}" for c in VALIDITY_FIELDS)


def cannot_merge(msg: str) -> ValidationFailed:
    return ValidationFailed(msg, code="cannot_merge")


async def _lock_pair(
    session: AsyncSession, ws: UUID, cmd: MergeNodes
) -> dict[UUID, dict[str, Any]]:
    rows = (
        (
            await session.execute(
                text(
                    "SELECT id, node_type_id, display_name, lifecycle, version, groups, "
                    "power_interest, saved_as_draft FROM node "
                    "WHERE workspace_id = :ws AND id = ANY(:ids) ORDER BY id FOR UPDATE"
                ),
                {"ws": ws, "ids": sorted({cmd.duplicate_id, cmd.kept_id}, key=str)},
            )
        )
        .mappings()
        .all()
    )
    found = {r["id"]: dict(r) for r in rows}
    if cmd.duplicate_id == cmd.kept_id or len(found) != 2:
        raise cannot_merge("Both records must exist and be different.")
    for node_id, expected in (
        (cmd.duplicate_id, cmd.duplicate_version),
        (cmd.kept_id, cmd.kept_version),
    ):
        if expected is not None and found[node_id]["version"] != expected:
            raise VersionConflict(current_version=found[node_id]["version"])
    dup, kept = found[cmd.duplicate_id], found[cmd.kept_id]
    if dup["lifecycle"] != "active" or kept["lifecycle"] != "active":
        raise cannot_merge("Both records must be active.")
    if dup["node_type_id"] != kept["node_type_id"]:
        raise cannot_merge("Only records of the same type can be merged.")
    return found


async def _merged_aliases(
    session: AsyncSession, ws: UUID, dup: dict[str, Any], kept: dict[str, Any]
) -> list[str] | None:
    """The kept record's aliases plus the duplicate's name and aliases, by name key, capped at
    the alias limit; ``None`` when nothing is added."""

    async def aliases(node_id: UUID) -> list[str]:
        rows = await session.execute(
            text(
                "SELECT alias FROM node_alias WHERE workspace_id = :ws AND node_id = :n "
                "ORDER BY lower(alias), alias"
            ),
            {"ws": ws, "n": node_id},
        )
        return [str(a) for a in rows.scalars()]

    current = await aliases(kept["id"])
    candidates = [dup["display_name"], *(await aliases(dup["id"]))]
    names = [kept["display_name"], *current, *candidates]
    keys = list(
        (
            await session.execute(
                text(
                    "SELECT ARRAY(SELECT octopus_name_key(u.x) FROM unnest(CAST(:names AS text[])) "
                    "WITH ORDINALITY AS u(x, i) ORDER BY u.i)"
                ),
                {"names": names},
            )
        ).scalar_one()
    )
    seen = set(keys[: 1 + len(current)])
    out = list(current)
    for name, key in zip(candidates, keys[1 + len(current) :], strict=True):
        if key in seen or len(out) >= MAX_ALIASES:
            continue
        seen.add(key)
        out.append(name)
    return out if len(out) > len(current) else None


async def _unknown_properties(
    session: AsyncSession, ws: UUID, dup: dict[str, Any], kept: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The duplicate's answers for the properties the kept record leaves unknown, each still
    valid for the type, and the validity of the temporal ones."""
    rows = (
        (
            await session.execute(
                text(
                    "SELECT pd.key, pd.is_temporal, pv.node_id, pv.value_state, pv.value, "  # noqa: S608
                    f"{_cols('pv')} "
                    "FROM property_value pv JOIN property_def pd "
                    "ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
                    "WHERE pv.workspace_id = :ws AND pv.node_id = ANY(:ids) "
                    "AND pv.lifecycle = 'active' AND pd.deprecated_at IS NULL"
                ),
                {"ws": ws, "ids": [dup["id"], kept["id"]]},
            )
        )
        .mappings()
        .all()
    )
    answered = {r["key"] for r in rows if r["node_id"] == kept["id"]}
    compiled = await get_compiled(session, ws, kept["node_type_id"])
    member_ids = frozenset(
        (
            await session.execute(
                text("SELECT user_id FROM membership WHERE workspace_id = :ws"), {"ws": ws}
            )
        ).scalars()
    )
    properties: dict[str, Any] = {}
    validity: dict[str, Any] = {}
    for row in rows:
        if row["node_id"] != dup["id"] or row["key"] in answered:
            continue
        raw = {"state": row["value_state"]}
        if row["value_state"] == "value":
            raw["value"] = row["value"]
        try:
            compiled.validate_inputs({row["key"]: raw}, mode="draft", member_ids=member_ids)
        except ValidationFailed:
            continue  # no longer valid for the type: it stays on the archived duplicate
        properties[row["key"]] = raw
        if row["is_temporal"]:
            validity[row["key"]] = from_columns(row)
    return properties, validity


async def _merged_groups(
    session: AsyncSession, ws: UUID, dup: dict[str, Any], kept: dict[str, Any]
) -> list[str] | None:
    """The kept record's groups plus the duplicate's in categories that apply to the type and
    where the kept record has no value; ``None`` when nothing is added."""
    if not dup["groups"]:
        return None
    rows = (
        (
            await session.execute(
                text(
                    "SELECT lower(g.name) AS key, g.category_id, "
                    "CAST(:nt AS uuid) = ANY(c.node_type_ids) AS applies "
                    "FROM node_group g JOIN group_category c "
                    "ON c.workspace_id = g.workspace_id AND c.id = g.category_id "
                    "WHERE g.workspace_id = :ws AND lower(g.name) = ANY(:keys)"
                ),
                {
                    "ws": ws,
                    "nt": kept["node_type_id"],
                    "keys": [g.lower() for g in [*dup["groups"], *kept["groups"]]],
                },
            )
        )
        .mappings()
        .all()
    )
    info = {r["key"]: r for r in rows}
    taken = {info[g.lower()]["category_id"] for g in kept["groups"] if g.lower() in info}
    added: list[str] = []
    for group in dup["groups"]:
        row = info.get(group.lower())
        if row is None or not row["applies"] or row["category_id"] in taken:
            continue
        taken.add(row["category_id"])
        added.append(group)
    return [*kept["groups"], *added] if added else None


async def _power_interest(
    session: AsyncSession, ws: UUID, dup: dict[str, Any], kept: dict[str, Any]
) -> str | None:
    if dup["power_interest"] is None or kept["power_interest"] is not None:
        return None
    enabled = (
        await session.execute(
            text("SELECT has_power_interest FROM node_type WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": kept["node_type_id"]},
        )
    ).scalar_one()
    return str(dup["power_interest"]) if enabled else None


async def _recreate_links(
    session: AsyncSession,
    ctx: WorkspaceContext,
    ws: UUID,
    rel_ids: list[UUID],
    dup: UUID,
    kept: UUID,
) -> list[UUID]:
    """Re-create each of the duplicate's (just archived) relationships on the kept record."""
    if not rel_ids:
        return []
    rows = (
        (
            await session.execute(
                text(
                    "SELECT r.id, r.relationship_type_id, r.source_id, r.target_id, "  # noqa: S608
                    "r.context_node_id, r.claim_type::text AS claim_type, "
                    "r.verification::text AS verification, "
                    f"{_cols('r')}, "
                    "ctx.lifecycle AS context_lifecycle "
                    "FROM relationship r LEFT JOIN node ctx ON ctx.workspace_id = r.workspace_id "
                    "AND ctx.id = r.context_node_id "
                    "WHERE r.workspace_id = :ws AND r.id = ANY(:ids) ORDER BY r.id"
                ),
                {"ws": ws, "ids": rel_ids},
            )
        )
        .mappings()
        .all()
    )
    created: list[UUID] = []
    for row in rows:
        source = kept if row["source_id"] == dup else row["source_id"]
        target = kept if row["target_id"] == dup else row["target_id"]
        context = kept if row["context_node_id"] == dup else row["context_node_id"]
        if source == target == kept:
            continue  # a link between the two records, or a self-link: nothing left to join
        if context is not None and context != kept and row["context_lifecycle"] != "active":
            continue
        rt = await load_rules(session, ws, type_id=row["relationship_type_id"])
        if rt.archived:
            continue
        low, high = canonical(rt, source, target)
        candidate = Candidate(low, high, context, cols_of(row))
        if await overlapping_relationship_ids(session, ws, rt, candidate):
            continue  # an equivalent active link already exists
        result = await handle_create_relationship(
            session,
            ctx,
            CreateRelationship(
                relationship_type_key=rt.key,
                source_id=source,
                target_id=target,
                validity=from_columns(row),
                context_node_id=context,
                claim=ClaimIn.model_validate(
                    {"claim_type": row["claim_type"], "verification": row["verification"]}
                ),
            ),
        )
        created.extend(result.target_ids)
        await session.execute(
            _KEEP_LINK_CLAIM, {"ws": ws, "new": result.target_ids[0], "old": row["id"]}
        )
    return created


# A merged copy keeps who asserted it, how it was obtained and how far it was checked: a merge
# moves claims, it doesn't re-assert them as the merging person's manual facts (ADR-0003).
_CLAIM_COLUMNS = (
    "claim_type = s.claim_type, origin = s.origin, verification = s.verification, "
    "asserted_by = s.asserted_by, last_confirmed_at = s.last_confirmed_at"
)

_KEEP_LINK_CLAIM = text(
    f"UPDATE relationship r SET {_CLAIM_COLUMNS} FROM relationship s "  # noqa: S608
    "WHERE r.workspace_id = :ws AND s.workspace_id = :ws AND r.id = :new AND s.id = :old"
)

_KEEP_VALUE_CLAIMS = text(
    "WITH s AS (SELECT DISTINCT ON (d.property_def_id) d.property_def_id, d.claim_type, "  # noqa: S608
    "d.origin, d.verification, d.asserted_by, d.last_confirmed_at "
    "FROM property_value d JOIN property_def pd "
    "ON pd.workspace_id = d.workspace_id AND pd.id = d.property_def_id "
    "WHERE d.workspace_id = :ws AND d.node_id = :dup AND d.lifecycle <> 'superseded' "
    "AND pd.key = ANY(:keys) ORDER BY d.property_def_id, (d.lifecycle = 'active') DESC) "
    f"UPDATE property_value k SET {_CLAIM_COLUMNS} FROM s "
    "WHERE k.workspace_id = :ws AND k.node_id = :kept AND k.property_def_id = s.property_def_id "
    "AND k.lifecycle = 'active'"
)


async def handle_merge_nodes(
    session: AsyncSession, ctx: WorkspaceContext, cmd: MergeNodes
) -> CommandResult:
    if ctx.workspace_id is None:
        raise NotFound()
    if ctx.origin != "manual":
        raise cannot_merge("Merging records is a manual action.")
    ws = ctx.workspace_id
    nodes = await _lock_pair(session, ws, cmd)
    dup, kept = nodes[cmd.duplicate_id], nodes[cmd.kept_id]

    # Everything is read before the duplicate is archived.
    aliases = await _merged_aliases(session, ws, dup, kept)
    properties, validity = await _unknown_properties(session, ws, dup, kept)
    groups = await _merged_groups(session, ws, dup, kept)
    power_interest = await _power_interest(session, ws, dup, kept)

    archived = await handle_archive_node(
        session, ctx, ArchiveNode(node_id=dup["id"], expected_version=dup["version"])
    )
    archived_rels = [i for i in archived.target_ids if i != dup["id"]]

    field_keys: list[str] = ["merged_into"]
    if aliases is not None or properties or groups is not None or power_interest is not None:
        # Active save when the result is complete and not saved as a draft; otherwise draft
        # (an incomplete record cannot be saved active).
        compiled = await get_compiled(session, ws, kept["node_type_id"])
        answered = set(
            (
                await session.execute(
                    text(
                        "SELECT pd.key FROM property_value pv JOIN property_def pd "
                        "ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
                        "WHERE pv.workspace_id = :ws AND pv.node_id = :n "
                        "AND pv.lifecycle = 'active' AND pd.deprecated_at IS NULL"
                    ),
                    {"ws": ws, "n": kept["id"]},
                )
            ).scalars()
        ) | set(properties)
        complete = compiled.is_complete({k: {"state": "value"} for k in answered})
        updated = await handle_update_node(
            session,
            ctx,
            UpdateNode.model_validate(
                {
                    "node_id": kept["id"],
                    "expected_version": kept["version"],
                    "aliases": aliases,
                    "properties": properties,
                    "property_validity": validity,
                    "groups": groups,
                    "power_interest": power_interest,
                    "mode": "active" if complete and not kept["saved_as_draft"] else "draft",
                }
            ),
        )
        field_keys += updated.field_keys
        if properties:
            await session.execute(
                _KEEP_VALUE_CLAIMS,
                {"ws": ws, "dup": dup["id"], "kept": kept["id"], "keys": list(properties)},
            )
    created = await _recreate_links(session, ctx, ws, archived_rels, dup["id"], kept["id"])
    if archived_rels:
        field_keys.append("relationships")
    return CommandResult(
        value={"kept_id": kept["id"], "duplicate_id": dup["id"], "relationship_ids": created},
        target_ids=[kept["id"], dup["id"], *created, *archived_rels],
        field_keys=list(dict.fromkeys([*field_keys, "lifecycle"])),
    )
