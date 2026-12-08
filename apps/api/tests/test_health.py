import logging

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from octopus.main import create_app
from octopus.platform.access_log import StripQueryStringFilter
from octopus.platform.errors import NotFound


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver")


async def test_health_returns_ok() -> None:
    async with _client(create_app()) as client:
        response = await client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_domain_error_renders_problem_details() -> None:
    app = create_app()

    @app.get("/api/v1/_test/not-found")
    async def _raise() -> None:  # pyright: ignore[reportUnusedFunction]
        raise NotFound()

    async with _client(app) as client:
        response = await client.get("/api/v1/_test/not-found")
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body["type"] == "not_found"
    assert body["status"] == 404
    assert isinstance(body["title"], str) and body["title"]


async def test_unknown_route_is_problem_not_found() -> None:
    async with _client(create_app()) as client:
        response = await client.get("/api/v1/does-not-exist")
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.json()["type"] == "not_found"


async def test_unhandled_exception_is_generic_problem_500() -> None:
    """L6: unexpected errors never leak internals (messages, types, tracebacks)."""
    app = create_app()

    @app.get("/api/v1/_test/boom")
    async def _boom() -> None:  # pyright: ignore[reportUnusedFunction]
        raise RuntimeError("SENTINEL_INTERNAL_7d1e connection string and stack details")

    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.get("/api/v1/_test/boom")
    assert response.status_code == 500
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body == {"type": "internal_error", "title": "Internal error", "status": 500}
    assert "SENTINEL" not in response.text
    assert "RuntimeError" not in response.text


def test_access_log_strips_query_strings() -> None:
    """L5: /auth/callback?code=…&state=… must not reach access logs."""
    create_app()
    create_app()  # idempotent: the filter is installed once
    logger = logging.getLogger("uvicorn.access")
    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:50000", "GET", "/auth/callback?code=SENTINEL_CODE&state=s", "1.1", 302),
        None,
    )
    assert logger.filter(record)
    assert "SENTINEL_CODE" not in record.getMessage()
    assert "/auth/callback" in record.getMessage()
    assert sum(isinstance(f, StripQueryStringFilter) for f in logger.filters) == 1
