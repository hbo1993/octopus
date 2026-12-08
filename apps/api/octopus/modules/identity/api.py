"""Login, callback, logout and the current-user endpoint."""

from __future__ import annotations

import re
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from octopus.modules.identity.deps import CsrfProtected, CurrentSession
from octopus.modules.identity.oidc import OidcClient
from octopus.modules.identity.sessions import (
    SESSION_COOKIE,
    create_session,
    delete_session,
    hash_token,
    upsert_user,
)
from octopus.platform.config import get_settings

auth_router = APIRouter(prefix="/auth", tags=["auth"])
me_router = APIRouter(prefix="/api/v1", tags=["identity"])

_SAFE_NEXT = re.compile(r"/(?![/\\])[A-Za-z0-9\-._~/?#\[\]@!$&'()*+,;=%]*")


def safe_next_path(raw: str | None) -> str:
    """Only same-origin relative paths; anything else falls back to '/' (no open redirect)."""
    if raw and len(raw) <= 2048 and _SAFE_NEXT.fullmatch(raw):
        return raw
    return "/"


async def _revoke_presented_session(request: Request) -> None:
    """Delete the server-side session behind any cookie the browser presents (no fixation or
    orphaned sessions when signing in again). Unknown or forged tokens are a no-op."""
    token = request.cookies.get(SESSION_COOKIE)
    if token and len(token) <= 256:
        await delete_session(hash_token(token))


def _oidc(request: Request) -> OidcClient:
    client: OidcClient = request.app.state.oidc
    return client


class MeOut(BaseModel):
    id: UUID
    email: str
    display_name: str
    can_create_workspaces: bool
    csrf_token: str


@auth_router.get("/login", status_code=302, response_class=RedirectResponse)
async def login(request: Request, next: str | None = Query(default=None)) -> RedirectResponse:
    await _revoke_presented_session(request)
    request.session.clear()
    request.session["next"] = safe_next_path(next)
    return await _oidc(request).authorize_redirect(request)


@auth_router.get("/callback", status_code=302, response_class=RedirectResponse)
async def callback(request: Request) -> RedirectResponse:
    identity = await _oidc(request).complete(request)
    next_path = safe_next_path(request.session.get("next"))
    request.session.clear()
    await _revoke_presented_session(request)

    user_id = await upsert_user(
        identity.issuer, identity.subject, identity.email, identity.display_name
    )
    token, _csrf = await create_session(user_id)
    settings = get_settings()
    response = RedirectResponse(settings.web_base_url.rstrip("/") + next_path, status_code=302)
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=settings.session_absolute_days * 86400,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return response


@auth_router.post("/logout", status_code=204, dependencies=[CsrfProtected])
async def logout(auth: CurrentSession) -> Response:
    await delete_session(auth.session_id)
    response = Response(status_code=204)
    settings = get_settings()
    response.delete_cookie(
        SESSION_COOKIE, path="/", httponly=True, secure=settings.cookie_secure, samesite="lax"
    )
    return response


@me_router.get("/me")
async def me(auth: CurrentSession) -> MeOut:
    return MeOut(
        id=auth.user.id,
        email=auth.user.email,
        display_name=auth.user.display_name,
        can_create_workspaces=get_settings().can_create_workspaces(auth.user.email),
        csrf_token=auth.csrf_token,
    )
