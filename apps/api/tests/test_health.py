from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from octopus.main import create_app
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
