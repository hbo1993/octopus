"""Test helpers. Fixtures are inserted through the migrator role (SET ROLE octopus_owner).

The owner is also subject to FORCE ROW LEVEL SECURITY, so tenant inserts set the workspace
context first, exactly like the application does.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from octopus.platform.db import app_engine

TENANT_TABLES = (
    "notification",
    "membership_change",
    "audit_event",
    "membership",
    "workspace",
    "session",
    "user_account",
)


@dataclass(frozen=True)
class OwnerDB:
    engine: AsyncEngine

    @asynccontextmanager
    async def connect(
        self, workspace_id: uuid.UUID | None = None, user_id: uuid.UUID | None = None
    ) -> AsyncGenerator[AsyncConnection]:
        async with self.engine.begin() as conn:
            await conn.execute(text("SET LOCAL ROLE octopus_owner"))
            await conn.execute(
                text(
                    "SELECT set_config('app.workspace_id', :ws, true), "
                    "set_config('app.user_id', :uid, true)"
                ),
                {"ws": str(workspace_id or ""), "uid": str(user_id or "")},
            )
            yield conn

    async def reset(self) -> None:
        async with self.connect() as conn:
            parts = await conn.execute(
                text(
                    "SELECT c.relname FROM pg_inherits i "
                    "JOIN pg_class c ON c.oid = i.inhrelid "
                    "JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'audit_event'"
                )
            )
            for (name,) in parts.all():
                await conn.execute(text(f'DROP TABLE IF EXISTS public."{name}"'))
            await conn.execute(text(f"TRUNCATE {', '.join(TENANT_TABLES)} CASCADE"))

    async def insert_user(self, email: str, display_name: str | None = None) -> uuid.UUID:
        user_id = uuid.uuid4()
        async with self.connect() as conn:
            await conn.execute(
                text(
                    "INSERT INTO user_account (id, issuer, subject, email, display_name) "
                    "VALUES (:id, 'http://localhost:8080/default', :sub, :email, :name)"
                ),
                {
                    "id": user_id,
                    "sub": email.split("@")[0],
                    "email": email,
                    "name": display_name or email.split("@")[0].title(),
                },
            )
        return user_id

    async def insert_workspace(
        self,
        name: str,
        created_by: uuid.UUID,
        data_flag: str = "synthetic",
        members: dict[uuid.UUID, str] | None = None,
    ) -> uuid.UUID:
        ws = uuid.uuid4()
        async with self.connect(ws) as conn:
            await conn.execute(
                text(
                    "INSERT INTO workspace (id, name, data_flag, created_by) "
                    "VALUES (:id, :name, :flag, :by)"
                ),
                {"id": ws, "name": name, "flag": data_flag, "by": created_by},
            )
            await conn.execute(text("SELECT octopus_create_audit_partition(:ws)"), {"ws": ws})
            for user_id, role in (members or {created_by: "admin"}).items():
                await conn.execute(
                    text(
                        "INSERT INTO membership (workspace_id, user_id, role, added_by) "
                        "VALUES (:ws, :u, :r, :by)"
                    ),
                    {"ws": ws, "u": user_id, "r": role, "by": created_by},
                )
        return ws

    async def fetch(
        self,
        sql: str,
        params: dict[str, Any] | None = None,
        workspace_id: uuid.UUID | None = None,
        user_id: uuid.UUID | None = None,
    ) -> list[dict[str, Any]]:
        async with self.connect(workspace_id, user_id) as conn:
            result = await conn.execute(text(sql), params or {})
            return [dict(row) for row in result.mappings().all()]


def make_owner_db(url: str) -> OwnerDB:
    return OwnerDB(create_async_engine(url, hide_parameters=True))


def forged_context(ws: uuid.UUID, user: uuid.UUID) -> AbstractAsyncContextManager[AsyncConnection]:
    """Raw app-role transaction with a forged context (workspace_session refuses non-members)."""

    @asynccontextmanager
    async def ctx() -> AsyncGenerator[AsyncConnection]:
        async with app_engine().begin() as conn:
            await conn.execute(
                text(
                    "SELECT set_config('app.workspace_id', :w, true), "
                    "set_config('app.user_id', :u, true)"
                ),
                {"w": str(ws), "u": str(user)},
            )
            yield conn

    return ctx()
