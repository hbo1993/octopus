"""Authentication and CSRF dependencies."""

from __future__ import annotations

import secrets
from typing import Annotated

from fastapi import Depends, Request

from octopus.modules.identity.sessions import (
    SESSION_COOKIE,
    AuthSession,
    UserAccount,
    load_session,
)
from octopus.platform.errors import ForbiddenAction, Unauthenticated

CSRF_HEADER = "X-Octopus-CSRF"


async def current_session(request: Request) -> AuthSession:
    token = request.cookies.get(SESSION_COOKIE)
    auth = await load_session(token) if token else None
    if auth is None:
        raise Unauthenticated()
    return auth


async def current_user(auth: Annotated[AuthSession, Depends(current_session)]) -> UserAccount:
    return auth.user


async def require_csrf(
    request: Request, auth: Annotated[AuthSession, Depends(current_session)]
) -> None:
    """Double-submit check for state-changing requests (in addition to SameSite=Lax)."""
    header = request.headers.get(CSRF_HEADER, "")
    if not header or not secrets.compare_digest(header, auth.csrf_token):
        raise ForbiddenAction("CSRF token missing or invalid")


CurrentSession = Annotated[AuthSession, Depends(current_session)]
CurrentUser = Annotated[UserAccount, Depends(current_user)]
CsrfProtected = Depends(require_csrf)
