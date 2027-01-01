"""Ontology read side. Every query filters by workspace explicitly; RLS is the backstop."""

from __future__ import annotations

import hashlib
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.ontology.schemas import (
    EndpointTypeOut,
    NodeTypeOut,
    OptionOut,
    ParticipantDefOut,
    PropertyDefOut,
    PropertyDeleteImpactOut,
    RelationshipTypeOut,
)
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound
from octopus.platform.icons import ICON_KEYS

_TYPE_COLS = (
    "id, key, label, description, icon, color, version, archived_at, "
    "is_association, is_context_capable, has_power_interest, is_event, is_milestone, is_person, "
    "has_notes, can_have_events, can_have_milestones, primary_display_property_id, "
    "secondary_display_property_id, appearance"
)
_PROP_COLS = (
    "id, node_type_id, key, label, description, datatype, required_for_complete, "
    "is_personal_data, options, constraints, display_order, version, "
    "default_value, is_temporal"
)
_PROP_ORDER = "ORDER BY display_order ASC NULLS LAST, key"


def property_out(row: Any) -> PropertyDefOut:
    raw: list[dict[str, Any]] = row["options"] or []
    options = [OptionOut.model_validate(o) for o in raw]
    return PropertyDefOut(
        id=row["id"],
        key=row["key"],
        label=row["label"],
        description=row["description"],
        datatype=row["datatype"],
        required_for_complete=row["required_for_complete"],
        is_personal_data=row["is_personal_data"],
        options=options,
        constraints=row["constraints"] or {},
        display_order=row["display_order"],
        version=row["version"],
        default_value=row["default_value"],
        is_temporal=row["is_temporal"],
    )


def node_type_out(
    row: Any, properties: list[PropertyDefOut], participants: list[ParticipantDefOut]
) -> NodeTypeOut:
    """A stored icon outside the curated set is kept in the row but reported as unrecognised."""
    d = dict(row)
    icon: str | None = d.pop("icon")
    # NULL = never set: the defaults (NodeTypeOut fills them in).
    if d.get("appearance") is None:
        d.pop("appearance", None)
    recognised = icon is None or icon in ICON_KEYS
    return NodeTypeOut(
        **d,
        icon=icon if recognised else None,
        icon_unrecognised=not recognised,
        properties=properties,
        participants=participants,
    )


async def fetch_property_def(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID, property_def_id: UUID
) -> PropertyDefOut:
    row = (
        (
            await session.execute(
                text(
                    f"SELECT {_PROP_COLS} FROM property_def "  # noqa: S608 - fixed literals
                    "WHERE workspace_id = :ws AND node_type_id = :nt AND id = :id "
                    "AND deprecated_at IS NULL"
                ),
                {"ws": workspace_id, "nt": node_type_id, "id": property_def_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return property_out(row)


async def _fetch_types(
    session: AsyncSession, workspace_id: UUID, include_archived: bool, only: UUID | None
) -> list[NodeTypeOut]:
    types = (
        (
            await session.execute(
                text(
                    f"SELECT {_TYPE_COLS} FROM node_type "  # noqa: S608 - fixed literals
                    "WHERE workspace_id = :ws "
                    "AND (CAST(:only AS uuid) IS NULL OR id = CAST(:only AS uuid)) "
                    "AND (:inc OR archived_at IS NULL) ORDER BY lower(label), key"
                ),
                {"ws": workspace_id, "only": only, "inc": include_archived},
            )
        )
        .mappings()
        .all()
    )
    props = (
        (
            await session.execute(
                text(
                    f"SELECT {_PROP_COLS} FROM property_def "  # noqa: S608 - fixed literals
                    f"WHERE workspace_id = :ws AND deprecated_at IS NULL {_PROP_ORDER}"
                ),
                {"ws": workspace_id},
            )
        )
        .mappings()
        .all()
    )
    by_type: dict[UUID, list[PropertyDefOut]] = {}
    for p in props:
        by_type.setdefault(p["node_type_id"], []).append(property_out(p))
    parts: dict[UUID, list[ParticipantDefOut]] = {}
    for d in await _participant_rows(session, workspace_id, only):
        parts.setdefault(d["node_type_id"], []).append(participant_out(d))
    return [node_type_out(t, by_type.get(t["id"], []), parts.get(t["id"], [])) for t in types]


_PARTICIPANT_SQL = text(
    "SELECT d.id, d.node_type_id, d.role_key, d.label, d.required, d.display_slot, d.version, "
    "rt.id AS rt_id, rt.key AS rt_key, rt.label AS rt_label "
    "FROM association_participant_def d JOIN relationship_type rt "
    "ON rt.workspace_id = d.workspace_id AND rt.id = d.relationship_type_id "
    "WHERE d.workspace_id = :ws "
    "AND (CAST(:only AS uuid) IS NULL OR d.node_type_id = CAST(:only AS uuid)) "
    "AND (CAST(:id AS uuid) IS NULL OR d.id = CAST(:id AS uuid)) "
    "ORDER BY d.created_at, d.id"
)


async def _participant_rows(
    session: AsyncSession, workspace_id: UUID, only: UUID | None, def_id: UUID | None = None
) -> list[Any]:
    rows = await session.execute(_PARTICIPANT_SQL, {"ws": workspace_id, "only": only, "id": def_id})
    return list(rows.mappings().all())


def participant_out(d: Any) -> ParticipantDefOut:
    return ParticipantDefOut(
        id=d["id"],
        role_key=d["role_key"],
        label=d["label"],
        relationship_type=EndpointTypeOut(id=d["rt_id"], key=d["rt_key"], label=d["rt_label"]),
        required=d["required"],
        display_slot=d["display_slot"],
        version=d["version"],
    )


async def fetch_participant_def(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID, def_id: UUID
) -> ParticipantDefOut:
    rows = await _participant_rows(session, workspace_id, node_type_id, def_id)
    if not rows:
        raise NotFound()
    return participant_out(rows[0])


async def fetch_node_type(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID
) -> NodeTypeOut:
    found = await _fetch_types(session, workspace_id, True, node_type_id)
    if not found:
        raise NotFound()
    return found[0]


async def property_impact(
    session: AsyncSession, workspace_id: UUID, node_type_id: UUID, property_def_id: UUID
) -> PropertyDeleteImpactOut:
    """Count of entities with an active value, and a fingerprint over the property's version
    and every value row (any lifecycle) that a delete would remove. 404 for a missing or
    foreign property. Never returns values."""
    version = (
        await session.execute(
            text(
                "SELECT version FROM property_def "
                "WHERE workspace_id = :ws AND node_type_id = :nt AND id = :id"
            ),
            {"ws": workspace_id, "nt": node_type_id, "id": property_def_id},
        )
    ).scalar_one_or_none()
    if version is None:
        raise NotFound()
    rows = (
        await session.execute(
            text(
                "SELECT id, node_id, lifecycle, version FROM property_value "
                "WHERE workspace_id = :ws AND property_def_id = :id ORDER BY id"
            ),
            {"ws": workspace_id, "id": property_def_id},
        )
    ).all()
    lines = [f"{property_def_id}:{version}", *(f"{r.id}:{r.lifecycle}:{r.version}" for r in rows)]
    return PropertyDeleteImpactOut(
        node_type_id=node_type_id,
        property_id=property_def_id,
        entity_count=len({r.node_id for r in rows if r.lifecycle == "active"}),
        fingerprint=hashlib.sha256("\n".join(lines).encode()).hexdigest(),
    )


async def get_property_impact(
    ctx: WorkspaceContext, node_type_id: UUID, property_def_id: UUID
) -> PropertyDeleteImpactOut:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        return await property_impact(s, ctx.workspace_id, node_type_id, property_def_id)


async def list_node_types(ctx: WorkspaceContext, include_archived: bool) -> list[NodeTypeOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        return await _fetch_types(s, ctx.workspace_id, include_archived, None)


_RT_COLS = (
    "id, key, label, description, color, forward_label, inverse_label, is_symmetric, "
    "source_types, target_types, allow_self_loop, is_acyclic, is_ownership, version, "
    "archived_at, "
    "context_types, max_per_source, "
    "max_per_target, cardinality_scope, duplicate_policy"
)


async def _fetch_relationship_types(
    session: AsyncSession, workspace_id: UUID, include_archived: bool, only: UUID | None
) -> list[RelationshipTypeOut]:
    rows = (
        (
            await session.execute(
                text(
                    f"SELECT {_RT_COLS} FROM relationship_type "  # noqa: S608 - fixed literals
                    "WHERE workspace_id = :ws "
                    "AND (CAST(:only AS uuid) IS NULL OR id = CAST(:only AS uuid)) "
                    "AND (:inc OR archived_at IS NULL) ORDER BY lower(label), key"
                ),
                {"ws": workspace_id, "only": only, "inc": include_archived},
            )
        )
        .mappings()
        .all()
    )
    nt = {
        r["id"]: EndpointTypeOut(id=r["id"], key=r["key"], label=r["label"])
        for r in (
            await session.execute(
                text("SELECT id, key, label FROM node_type WHERE workspace_id = :ws"),
                {"ws": workspace_id},
            )
        )
        .mappings()
        .all()
    }

    def ends(ids: list[UUID] | None) -> list[EndpointTypeOut] | None:
        if ids is None:
            return None
        return [nt[i] for i in ids if i in nt]

    out: list[RelationshipTypeOut] = []
    for r in rows:
        d = dict(r)
        d["source_types"] = ends(d["source_types"])
        d["target_types"] = ends(d["target_types"])
        d["context_types"] = ends(d["context_types"])
        out.append(RelationshipTypeOut(**d))
    return out


async def fetch_relationship_type(
    session: AsyncSession, workspace_id: UUID, relationship_type_id: UUID
) -> RelationshipTypeOut:
    found = await _fetch_relationship_types(session, workspace_id, True, relationship_type_id)
    if not found:
        raise NotFound()
    return found[0]


async def list_relationship_types(
    ctx: WorkspaceContext, include_archived: bool
) -> list[RelationshipTypeOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        return await _fetch_relationship_types(s, ctx.workspace_id, include_archived, None)
