"""Test helpers. Fixtures are inserted through the migrator role (SET ROLE octopus_owner).

The owner is also subject to FORCE ROW LEVEL SECURITY, so tenant inserts set the workspace
context first, exactly like the application does.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from octopus.platform.db import app_engine

if TYPE_CHECKING:
    from tests.conftest import SignedInUser

TENANT_TABLES = (
    "evidence_link",
    "evidence",
    "claim_history",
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
        members: dict[uuid.UUID, str] | None = None,
    ) -> uuid.UUID:
        ws = uuid.uuid4()
        async with self.connect(ws) as conn:
            await conn.execute(
                text("INSERT INTO workspace (id, name, created_by) VALUES (:id, :name, :by)"),
                {"id": ws, "name": name, "by": created_by},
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


class Env:
    """HTTP helper for graph tests: one workspace with an admin, an editor and a viewer."""

    def __init__(
        self,
        client: AsyncClient,
        admin: SignedInUser,
        editor: SignedInUser,
        viewer: SignedInUser,
        ws: str,
    ) -> None:
        self.client, self.admin, self.editor, self.viewer, self.ws = (
            client,
            admin,
            editor,
            viewer,
            ws,
        )
        self.root = f"/api/v1/workspaces/{ws}"

    async def admin_post(self, path: str, json: Any = None) -> Any:
        r = await self.client.post(f"{self.root}{path}", json=json, headers=self.admin.headers)
        assert r.status_code == 201, r.text
        return r.json()

    async def node_type(self, label: str) -> dict[str, Any]:
        return await self.admin_post("/node-types", {"label": label})

    async def rel_type(self, label: str = "Reports To", **extra: Any) -> dict[str, Any]:
        body = {"label": label, "forward_label": "reports to", "inverse_label": "manages", **extra}
        return await self.admin_post("/relationship-types", body)

    async def node(self, type_key: str, name: str) -> dict[str, Any]:
        r = await self.client.post(
            f"{self.root}/nodes",
            json={"node_type_key": type_key, "display_name": name},
            headers=self.editor.headers,
        )
        assert r.status_code == 201, r.text
        return r.json()

    async def create(self, type_key: str, src: str, tgt: str, who: str = "editor") -> Any:
        user = getattr(self, who)
        return await self.client.post(
            f"{self.root}/relationships",
            json={"relationship_type_key": type_key, "source_id": src, "target_id": tgt},
            headers=user.headers,
        )

    async def act(self, rel: dict[str, Any], action: str, version: int | None = None) -> Any:
        v = rel["version"] if version is None else version
        return await self.client.post(
            f"{self.root}/relationships/{rel['id']}/{action}",
            headers={**self.editor.headers, "If-Match": f'"{v}"'},
        )

    async def node_rels(self, node_id: str, **params: Any) -> list[dict[str, Any]]:
        r = await self.client.get(
            f"{self.root}/nodes/{node_id}/relationships", params=params, headers=self.admin.cookies
        )
        assert r.status_code == 200, r.text
        return r.json()


# pg_advisory_xact_lock(bigint) is reported as classid = high 32 bits, objid = low 32 bits.
ADVISORY_WAITERS_SQL = (
    "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted "
    "AND objsubid = 1 AND classid::bigint = ((hashtextextended(:k, 0) >> 32) & 4294967295) "
    "AND objid::bigint = (hashtextextended(:k, 0) & 4294967295)"
)
INSERT_RELATIONSHIP_SQL = (
    "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, target_id, "
    "asserted_by, created_by, updated_by) VALUES (:ws, :id, :rt, :s, :t, :u, :u, :u)"
)


WAIT_SECONDS = 5.0


async def wait_for_advisory_waiter(owner_db: OwnerDB, key: str) -> None:
    """Until some transaction waits on the advisory lock of ``key``; fails after WAIT_SECONDS."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + WAIT_SECONDS
    while (await owner_db.fetch(ADVISORY_WAITERS_SQL, {"k": key}))[0]["n"] == 0:
        if loop.time() > deadline:
            raise AssertionError("the command never waited on the anchor's advisory lock")
        await asyncio.sleep(0.02)


async def race_on_anchor(
    owner_db: OwnerDB,
    ws: str,
    user: uuid.UUID,
    key: str,
    start: Callable[[], Awaitable[Any]],
    conflicting: dict[str, Any],
) -> tuple[Any, uuid.UUID]:
    """Deterministic rule race (plan M1.4 decision 8, Review Focus 4).

    A second connection holds the advisory lock on ``key`` (an anchor key exactly as
    ``graph.rules`` builds it), the command is started and must be seen waiting on it, then a
    conflicting relationship (``conflicting``: ``rt``, ``s``, ``t``) is committed, which releases
    the lock. The command must then see the committed row. Returns the command's result and the
    conflicting row's ID. Without the lock the command finishes before the row exists.
    """
    rel_id = uuid.uuid4()
    async with owner_db.connect(uuid.UUID(ws), user) as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key}
        )
        task = asyncio.ensure_future(start())
        try:
            await wait_for_advisory_waiter(owner_db, key)
        except AssertionError:
            await task
            raise
        await conn.execute(
            text(INSERT_RELATIONSHIP_SQL),
            {"ws": uuid.UUID(ws), "id": rel_id, "u": user, **conflicting},
        )
    return await asyncio.wait_for(task, 10), rel_id


async def group_category(
    client: AsyncClient,
    root: str,
    admin: SignedInUser,
    name: str,
    node_type_ids: list[str],
    values: tuple[str, ...] = (),
) -> dict[str, Any]:
    """Create a group category for the given types, with its values; returns the category."""
    r = await client.post(
        f"{root}/group-categories",
        json={"name": name, "node_type_ids": node_type_ids},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    category: dict[str, Any] = r.json()
    for value in values:
        created = await client.post(
            f"{root}/groups",
            json={"name": value, "category_id": category["id"]},
            headers=admin.headers,
        )
        assert created.status_code == 201, created.text
    return category


async def builtin_person(client: AsyncClient, root: str, user: SignedInUser) -> dict[str, Any]:
    """The workspace's built-in Person node type (every new workspace has one)."""
    r = await client.get(f"{root}/node-types", headers=user.cookies)
    assert r.status_code == 200, r.text
    person: dict[str, Any] = next(t for t in r.json() if t["is_person"])
    return person
