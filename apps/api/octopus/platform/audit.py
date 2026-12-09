"""Append-only audit. Events carry IDs and stable field keys only, never values."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

if TYPE_CHECKING:
    from octopus.modules.commands.bus import WorkspaceContext

_FIELD_KEY = re.compile(r"[a-z][a-z0-9_]{0,62}")
_COMMAND = re.compile(r"[a-z_]+\.[a-z_]+")

_INSERT = text(
    "INSERT INTO audit_event (workspace_id, actor_id, actor_kind, approver_id, source, command, "
    "target_ids, field_keys, request_id) "
    "VALUES (:workspace_id, :actor_id, :actor_kind, :approver_id, :source, :command, "
    "CAST(:target_ids AS uuid[]), CAST(:field_keys AS text[]), :request_id)"
)


async def append_audit(
    session: AsyncSession,
    ctx: WorkspaceContext,
    command: str,
    target_ids: list[UUID],
    field_keys: list[str],
    *,
    actor_kind: Literal["user", "ai_for_user"] = "user",
    source: str = "manual",
    approver_id: UUID | None = None,
) -> None:
    if ctx.workspace_id is None:
        raise ValueError("audit requires a workspace context")
    if not _COMMAND.fullmatch(command):
        raise ValueError("invalid command name for audit")
    for key in field_keys:
        if not _FIELD_KEY.fullmatch(key):
            raise ValueError("audit field key must match ^[a-z][a-z0-9_]{0,62}$")
    await session.execute(
        _INSERT,
        {
            "workspace_id": ctx.workspace_id,
            "actor_id": ctx.user_id,
            "actor_kind": actor_kind,
            "approver_id": approver_id,
            "source": source,
            "command": command,
            "target_ids": [str(t) for t in target_ids],
            "field_keys": list(field_keys),
            "request_id": ctx.request_id,
        },
    )
