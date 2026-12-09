"""Graph read side. Every query filters by workspace explicitly; RLS is the backstop."""

from __future__ import annotations

import base64
import binascii
import json
from typing import Any, cast
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph.schemas import (
    ClaimOut,
    NodeOut,
    NodePage,
    NodeSummary,
    PropertyValueOut,
    TypeRef,
)
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed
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


def _summary(row: Any) -> NodeSummary:
    return NodeSummary(
        id=row["id"],
        type=TypeRef(id=row["type_id"], key=row["type_key"], label=row["type_label"]),
        display_name=row["display_name"],
        is_draft=row["is_draft"],
        lifecycle=row["lifecycle"],
        updated_at=row["updated_at"],
        version=row["version"],
    )


_NODE_COLS = (
    "n.id, n.display_name, n.is_draft, n.lifecycle, n.updated_at, n.version, n.created_at, "
    "n.claim_type, n.origin, n.verification, n.distribution, n.asserted_by, n.recorded_at, "
    "nt.id AS type_id, nt.key AS type_key, nt.label AS type_label"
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
                text(
                    "SELECT pv.id, pv.value_state, pv.value, pv.version, pv.conformance, "
                    "pd.key, pd.datatype, pd.options FROM property_value pv "
                    "JOIN property_def pd ON pd.workspace_id = pv.workspace_id "
                    "AND pd.id = pv.property_def_id "
                    "WHERE pv.workspace_id = :ws AND pv.node_id = :id "
                    "AND pv.lifecycle = 'active' AND pd.deprecated_at IS NULL"
                ),
                {"ws": workspace_id, "id": node_id},
            )
        )
        .mappings()
        .all()
    )
    props = {v["key"]: _property_out(v) for v in values}
    return NodeOut(
        **_summary(row).model_dump(),
        claim=ClaimOut(
            claim_type=row["claim_type"],
            origin=row["origin"],
            verification=row["verification"],
            lifecycle=row["lifecycle"],
            distribution=row["distribution"],
            asserted_by=row["asserted_by"],
            recorded_at=row["recorded_at"],
        ),
        properties=props,
        created_at=row["created_at"],
    )


def _property_out(v: Any) -> PropertyValueOut:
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
    )


async def get_node(ctx: WorkspaceContext, node_id: UUID) -> NodeOut:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        return await fetch_node(s, ctx.workspace_id, node_id)


async def list_nodes(
    ctx: WorkspaceContext,
    *,
    type_key: str | None,
    q: str | None,
    include_archived: bool,
    limit: int,
    cursor: str | None,
) -> NodePage:
    after = decode_cursor(cursor) if cursor else None
    if q is not None and len(q) > MAX_QUERY_LENGTH:
        raise ValidationFailed("Search text is too long")
    pattern = f"%{escape_like(q)}%" if q else None
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        assert ctx.workspace_id is not None
        rows = (
            (
                await s.execute(
                    text(
                        f"SELECT {_NODE_COLS}, lower(n.display_name) AS sort_key "  # noqa: S608
                        "FROM node n JOIN node_type nt ON nt.workspace_id = n.workspace_id "
                        "AND nt.id = n.node_type_id WHERE n.workspace_id = :ws "
                        "AND (CAST(:type AS text) IS NULL OR nt.key = CAST(:type AS text)) "
                        "AND (:inc OR n.lifecycle <> 'archived') "
                        "AND (CAST(:pat AS text) IS NULL "
                        "OR n.display_name ILIKE CAST(:pat AS text) ESCAPE '\\') "
                        "AND (CAST(:cn AS text) IS NULL "
                        "OR (lower(n.display_name), n.id) > "
                        "(CAST(:cn AS text), CAST(:ci AS uuid))) "
                        "ORDER BY lower(n.display_name), n.id LIMIT :lim"
                    ),
                    {
                        "ws": ctx.workspace_id,
                        "type": type_key,
                        "inc": include_archived,
                        "pat": pattern,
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
    more = len(rows) > limit
    return NodePage(
        items=[_summary(r) for r in page],
        next_cursor=encode_cursor(page[-1]["sort_key"], page[-1]["id"]) if more else None,
    )
