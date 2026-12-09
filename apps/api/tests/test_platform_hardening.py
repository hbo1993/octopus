"""Platform hardening from the CP2 security review: log hygiene and request size limits."""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.platform import db
from octopus.platform.config import Settings
from tests.conftest import create_test_session
from tests.test_workspaces import create_ws

LIMIT = 256 * 1024


def test_engines_hide_parameters(settings: Settings) -> None:
    assert db.app_engine().sync_engine.hide_parameters is True
    engine = db.configure(settings.database_url_app)
    assert engine.sync_engine.hide_parameters is True


async def test_database_errors_do_not_carry_bound_parameters() -> None:
    user = await create_test_session("logger@synthetic.test")
    with pytest.raises(DBAPIError) as exc:
        async with db.workspace_session(None, user.user_id) as s:
            await s.execute(
                text("SELECT 1 / (CAST(:a AS int) - CAST(:b AS int))"), {"a": 424242, "b": 424242}
            )
    assert "424242" not in str(exc.value)
    assert "parameters hidden" in str(exc.value)


async def test_oversized_body_rejected_by_content_length(client: AsyncClient) -> None:
    user = await create_test_session("big@synthetic.test")
    r = await client.post("/api/v1/workspaces", content=b" " * (LIMIT + 1), headers=user.headers)
    assert r.status_code == 413
    body = r.json()
    assert body["type"] == "validation_failed"
    assert body["detail"] == "Request body too large"
    assert body["status"] == 413
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.headers["x-request-id"]


async def test_oversized_chunked_body_rejected(client: AsyncClient) -> None:
    user = await create_test_session("chunk@synthetic.test")

    async def chunks() -> AsyncIterator[bytes]:
        for _ in range(9):
            yield b" " * (32 * 1024)

    r = await client.post("/api/v1/workspaces", content=chunks(), headers=user.headers)
    assert r.status_code == 413
    assert r.json()["detail"] == "Request body too large"


async def test_body_at_the_limit_is_accepted(client: AsyncClient) -> None:
    user = await create_test_session("edge@synthetic.test")
    r = await client.post("/api/v1/workspaces", content=b" " * LIMIT, headers=user.headers)
    assert r.status_code == 422  # reaches validation (empty JSON), not the size cap


async def test_normal_requests_unaffected(client: AsyncClient) -> None:
    user = await create_test_session("small@synthetic.test")
    assert await create_ws(client, user)
