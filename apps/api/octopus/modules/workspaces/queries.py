"""Read side. Every query filters by workspace explicitly; RLS is the backstop."""

from __future__ import annotations

import base64
import binascii
from datetime import datetime
from typing import cast
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.commands.policy import Role
from octopus.modules.workspaces.schemas import (
    AuditItem,
    AuditPage,
    MemberOut,
    WorkspaceOut,
    WorkspaceSummary,
)
from octopus.platform.config import get_settings
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed

_MEMBER_SQL = (
    "SELECT m.user_id, u.email, u.display_name, m.role, m.added_at, mn.node_id "
    "FROM membership m JOIN user_account u ON u.id = m.user_id "
    "LEFT JOIN member_node mn ON mn.workspace_id = m.workspace_id AND mn.user_id = m.user_id "
    "WHERE m.workspace_id = :ws"
)


async def resolve_role(workspace_id: UUID, user_id: UUID) -> Role:
    """Membership check for a request; non-members get NotFound (same as a missing ID)."""
    async with workspace_session(None, user_id) as s:
        role = (
            await s.execute(
                text("SELECT role FROM membership WHERE workspace_id = :ws AND user_id = :uid"),
                {"ws": workspace_id, "uid": user_id},
            )
        ).scalar_one_or_none()
    if role is None:
        raise NotFound()
    return cast(Role, role)


async def list_workspaces(user_id: UUID) -> list[WorkspaceSummary]:
    async with workspace_session(None, user_id) as s:
        rows = (
            await s.execute(
                text(
                    "SELECT w.id, w.name, m.role FROM membership m "
                    "JOIN workspace w ON w.id = m.workspace_id "
                    "WHERE m.user_id = :uid ORDER BY lower(w.name), w.id"
                ),
                {"uid": user_id},
            )
        ).mappings()
        return [WorkspaceSummary.model_validate(dict(r)) for r in rows]


async def get_workspace(ctx: WorkspaceContext) -> WorkspaceOut:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        row = (
            (
                await s.execute(
                    text(
                        "SELECT w.id, w.name, w.version, m.role, "
                        "(m.role = 'admin' AND w.created_by = m.user_id) AS can_delete, "
                        "n.id AS self_id, n.display_name AS self_name FROM workspace w "
                        "JOIN membership m ON m.workspace_id = w.id AND m.user_id = :uid "
                        "LEFT JOIN member_node mn ON mn.workspace_id = w.id "
                        "AND mn.user_id = m.user_id "
                        "LEFT JOIN node n ON n.workspace_id = mn.workspace_id "
                        "AND n.id = mn.node_id AND n.lifecycle = 'active' "
                        "WHERE w.id = :ws"
                    ),
                    {"ws": ctx.workspace_id, "uid": ctx.user_id},
                )
            )
            .mappings()
            .one_or_none()
        )
    if row is None:
        raise NotFound()
    data = dict(row)
    self_id, self_name = data.pop("self_id"), data.pop("self_name")
    return WorkspaceOut.model_validate(
        {
            **data,
            "self_node": {"id": self_id, "display_name": self_name} if self_id else None,
            "team_group": get_settings().team_group_name,
        }
    )


async def member_node_id(session: AsyncSession, ws: UUID, user_id: UUID) -> UUID | None:
    """The active node that represents this member, if they picked one."""
    return (
        await session.execute(
            text(
                "SELECT mn.node_id FROM member_node mn JOIN node n "
                "ON n.workspace_id = mn.workspace_id AND n.id = mn.node_id "
                "WHERE mn.workspace_id = :ws AND mn.user_id = :uid AND n.lifecycle = 'active'"
            ),
            {"ws": ws, "uid": user_id},
        )
    ).scalar_one_or_none()


async def fetch_member(session: AsyncSession, workspace_id: UUID, user_id: UUID) -> MemberOut:
    row = (
        (
            await session.execute(
                text(_MEMBER_SQL + " AND m.user_id = :uid"), {"ws": workspace_id, "uid": user_id}
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return MemberOut.model_validate(dict(row))


async def list_members(ctx: WorkspaceContext) -> list[MemberOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        rows = (
            await s.execute(
                text(_MEMBER_SQL + " ORDER BY m.added_at, lower(u.email)"),
                {"ws": ctx.workspace_id},
            )
        ).mappings()
        return [MemberOut.model_validate(dict(r)) for r in rows]


def _encode_cursor(occurred_at: datetime, event_id: UUID) -> str:
    raw = f"{occurred_at.isoformat()}|{event_id}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        when, event_id = base64.urlsafe_b64decode(padded).decode().split("|", 1)
        return datetime.fromisoformat(when), UUID(event_id)
    except (ValueError, binascii.Error, UnicodeDecodeError) as exc:
        raise ValidationFailed("Invalid cursor") from exc


async def list_audit(ctx: WorkspaceContext, cursor: str | None, limit: int) -> AuditPage:
    after_t, after_id = _decode_cursor(cursor) if cursor else (None, None)
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        rows = (
            await s.execute(
                text(
                    "SELECT id, occurred_at, actor_id, actor_kind, command, target_ids, field_keys "
                    "FROM audit_event WHERE workspace_id = :ws "
                    "AND (CAST(:t AS timestamptz) IS NULL "
                    "     OR (occurred_at, id) < (CAST(:t AS timestamptz), CAST(:id AS uuid))) "
                    "ORDER BY occurred_at DESC, id DESC LIMIT :limit"
                ),
                {"ws": ctx.workspace_id, "t": after_t, "id": after_id, "limit": limit + 1},
            )
        ).mappings()
        items = [AuditItem.model_validate(dict(r)) for r in rows]
    next_cursor = None
    if len(items) > limit:
        items = items[:limit]
        next_cursor = _encode_cursor(items[-1].occurred_at, items[-1].id)
    return AuditPage(items=items, next_cursor=next_cursor)
