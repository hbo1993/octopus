from __future__ import annotations

import re
from urllib.parse import parse_qs, urlparse

import pytest
from httpx import AsyncClient

from octopus.modules.identity.api import safe_next_path
from octopus.modules.identity.sessions import SESSION_COOKIE
from octopus.platform.config import Settings
from tests.conftest import create_test_session
from tests.helpers import OwnerDB


def _assert_problem(response_json: dict[str, object], type_: str, status: int) -> None:
    assert response_json["type"] == type_
    assert response_json["status"] == status
    # Never leak session or user details in error bodies.
    assert set(response_json) <= {"type", "title", "status", "detail"}


async def test_invalid_session_and_missing_csrf_rejected(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    # Missing cookie.
    r = await client.get("/api/v1/me")
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    _assert_problem(r.json(), "unauthenticated", 401)

    # Forged cookie.
    r = await client.get("/api/v1/me", headers={"Cookie": f"{SESSION_COOKIE}=forged-{'x' * 40}"})
    assert r.status_code == 401
    _assert_problem(r.json(), "unauthenticated", 401)

    # Absolute expiry passed.
    expired = await create_test_session("expired@synthetic.test")
    async with owner_db.connect() as conn:
        from sqlalchemy import text

        await conn.execute(
            text("UPDATE session SET expires_at = now() - interval '1 minute' WHERE user_id = :u"),
            {"u": expired.user_id},
        )
    r = await client.get("/api/v1/me", headers=expired.cookies)
    assert r.status_code == 401

    # Idle timeout passed (8 h default).
    idle = await create_test_session("idle@synthetic.test")
    async with owner_db.connect() as conn:
        from sqlalchemy import text

        await conn.execute(
            text(
                "UPDATE session SET last_active_at = now() - interval '9 hours' WHERE user_id = :u"
            ),
            {"u": idle.user_id},
        )
    r = await client.get("/api/v1/me", headers=idle.cookies)
    assert r.status_code == 401

    # Valid session but missing / wrong CSRF header on a state-changing request.
    valid = await create_test_session("valid@synthetic.test")
    r = await client.post("/auth/logout", headers=valid.cookies)
    assert r.status_code == 403
    _assert_problem(r.json(), "forbidden_action", 403)
    r = await client.post(
        "/auth/logout", headers={**valid.cookies, "X-Octopus-CSRF": "not-the-token"}
    )
    assert r.status_code == 403
    # Session survived the rejected attempts.
    r = await client.get("/api/v1/me", headers=valid.cookies)
    assert r.status_code == 200


async def test_me_returns_user_and_csrf_token(client: AsyncClient) -> None:
    s = await create_test_session("alice@synthetic.test", "Alice Synthetic")
    r = await client.get("/api/v1/me", headers=s.cookies)
    assert r.status_code == 200
    body = r.json()
    assert body == {
        "id": str(s.user_id),
        "email": "alice@synthetic.test",
        "display_name": "Alice Synthetic",
        "can_create_workspaces": True,
        "csrf_token": s.csrf,
    }


async def test_logout_deletes_session(client: AsyncClient, owner_db: OwnerDB) -> None:
    s = await create_test_session("alice@synthetic.test")
    r = await client.post("/auth/logout", headers=s.headers)
    assert r.status_code == 204
    assert SESSION_COOKIE in r.headers.get("set-cookie", "")
    rows = await owner_db.fetch("SELECT id FROM session WHERE user_id = :u", {"u": s.user_id})
    assert rows == []
    r = await client.get("/api/v1/me", headers=s.cookies)
    assert r.status_code == 401


async def test_session_token_is_not_stored_in_clear(owner_db: OwnerDB) -> None:
    s = await create_test_session("alice@synthetic.test")
    rows = await owner_db.fetch("SELECT id FROM session WHERE user_id = :u", {"u": s.user_id})
    assert rows and rows[0]["id"] != s.cookie
    assert re.fullmatch(r"[0-9a-f]{64}", rows[0]["id"])


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, "/"),
        ("/workspaces", "/workspaces"),
        ("/w/abc/home?x=1", "/w/abc/home?x=1"),
        ("//evil.example/path", "/"),
        ("https://evil.example", "/"),
        ("/\\evil.example", "/"),
        ("javascript:alert(1)", "/"),
    ],
)
def test_safe_next_path_blocks_open_redirects(raw: str | None, expected: str) -> None:
    assert safe_next_path(raw) == expected


async def test_oidc_round_trip_with_mock_idp(client: AsyncClient, settings: Settings) -> None:
    """Full Authorization Code + PKCE round trip against the local mock IdP (synthetic user)."""
    r = await client.get("/auth/login", params={"next": "/workspaces"})
    assert r.status_code == 302
    authorize_url = r.headers["location"]
    q = parse_qs(urlparse(authorize_url).query)
    issuer = settings.oidc_discovery_url.removesuffix("/.well-known/openid-configuration")
    assert authorize_url.partition("?")[0] == f"{issuer}/authorize"
    assert q["code_challenge_method"] == ["S256"]
    assert q["redirect_uri"] == [f"{settings.app_base_url.rstrip('/')}/auth/callback"]
    assert q["state"] and q["nonce"] and q["code_challenge"]

    async with AsyncClient() as idp:
        login = await idp.post(authorize_url, data={"username": "carol", "claims": ""})
    assert login.status_code == 302
    callback = urlparse(login.headers["location"])
    assert callback.path == "/auth/callback"

    r = await client.get(f"/auth/callback?{callback.query}")
    assert r.status_code == 302
    assert r.headers["location"] == f"{settings.web_base_url.rstrip('/')}/workspaces"
    session_cookie = client.cookies.get(SESSION_COOKIE)
    assert session_cookie

    me = await client.get("/api/v1/me")
    assert me.status_code == 200
    assert me.json()["email"] == "carol@synthetic.test"

    # Replaying the same callback (state already consumed) is rejected.
    replay = await client.get(f"/auth/callback?{callback.query}")
    assert replay.status_code == 401


async def test_login_revokes_presented_session(client: AsyncClient, owner_db: OwnerDB) -> None:
    """L1: starting a new login with an existing session cookie deletes that session row."""
    old = await create_test_session("alice@synthetic.test")
    keep = await create_test_session("bob@synthetic.test")
    r = await client.get("/auth/login", headers=old.cookies)
    assert r.status_code == 302
    assert (
        await owner_db.fetch("SELECT id FROM session WHERE user_id = :u", {"u": old.user_id}) == []
    )
    assert await owner_db.fetch("SELECT id FROM session WHERE user_id = :u", {"u": keep.user_id})
    r = await client.get("/api/v1/me", headers=old.cookies)
    assert r.status_code == 401


async def test_callback_replaces_presented_session(client: AsyncClient, owner_db: OwnerDB) -> None:
    """L1: completing sign-in deletes the session the browser presented, then issues a new one."""
    old = await create_test_session("old@synthetic.test")
    r = await client.get("/auth/login", params={"next": "/"})
    authorize_url = r.headers["location"]
    async with AsyncClient() as idp:
        login = await idp.post(authorize_url, data={"username": "carol", "claims": ""})
    callback = urlparse(login.headers["location"])

    client.cookies.set(SESSION_COOKIE, old.cookie)
    r = await client.get(f"/auth/callback?{callback.query}")
    assert r.status_code == 302
    assert (
        await owner_db.fetch("SELECT id FROM session WHERE user_id = :u", {"u": old.user_id}) == []
    )
    new_cookie = r.cookies.get(SESSION_COOKIE)
    assert new_cookie and new_cookie != old.cookie
    client.cookies.clear()
    me = await client.get("/api/v1/me", headers={"Cookie": f"{SESSION_COOKIE}={new_cookie}"})
    assert me.status_code == 200 and me.json()["email"] == "carol@synthetic.test"
