"""Server-side sessions and user upsert (non-tenant tables; no workspace context)."""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import text

from octopus.platform.config import get_settings
from octopus.platform.db import system_session

SESSION_COOKIE = "octopus_session"


@dataclass(frozen=True)
class UserAccount:
    id: UUID
    email: str
    display_name: str


@dataclass(frozen=True)
class AuthSession:
    session_id: str  # SHA-256 of the cookie token
    csrf_token: str
    user: UserAccount
    previous_login_at: datetime | None = None


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def upsert_user(issuer: str, subject: str, email: str, display_name: str) -> UUID:
    async with system_session() as s:
        user_id = (
            await s.execute(
                text(
                    "INSERT INTO user_account (issuer, subject, email, display_name) "
                    "VALUES (:iss, :sub, :email, :name) "
                    "ON CONFLICT (issuer, subject) DO UPDATE SET email = EXCLUDED.email, "
                    "display_name = EXCLUDED.display_name, last_seen_at = now() RETURNING id"
                ),
                {"iss": issuer, "sub": subject, "email": email, "name": display_name},
            )
        ).scalar_one()
    return UUID(str(user_id))


async def create_session(user_id: UUID) -> tuple[str, str]:
    """Returns (cookie token, csrf token). Only the token hash is persisted."""
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(32)
    days = get_settings().session_absolute_days
    async with system_session() as s:
        previous = (
            await s.execute(
                text("SELECT last_login_at FROM user_account WHERE id = :uid FOR UPDATE"),
                {"uid": user_id},
            )
        ).scalar_one()
        signed_in_at = (
            await s.execute(
                text(
                    "UPDATE user_account SET last_login_at = clock_timestamp() WHERE id = :uid "
                    "RETURNING last_login_at"
                ),
                {"uid": user_id},
            )
        ).scalar_one()
        await s.execute(
            text(
                "INSERT INTO session "
                "(id, user_id, csrf_token, expires_at, created_at, last_active_at, "
                "previous_login_at) "
                "VALUES (:id, :uid, :csrf, CAST(:at AS timestamptz) + "
                "make_interval(days => :days), :at, :at, :previous)"
            ),
            {
                "id": hash_token(token),
                "uid": user_id,
                "csrf": csrf,
                "days": days,
                "at": signed_in_at,
                "previous": previous,
            },
        )
    return token, csrf


async def load_session(token: str) -> AuthSession | None:
    """Valid session (absolute and idle expiry enforced); refreshes last_active_at."""
    if not token or len(token) > 256:
        return None
    session_id = hash_token(token)
    hours = get_settings().session_idle_hours
    async with system_session() as s:
        row = (
            (
                await s.execute(
                    text(
                        "SELECT s.csrf_token, s.previous_login_at, u.id, u.email, u.display_name "
                        "FROM session s JOIN user_account u ON u.id = s.user_id "
                        "WHERE s.id = :id AND s.expires_at > now() "
                        "AND s.last_active_at > now() - make_interval(hours => :hours)"
                    ),
                    {"id": session_id, "hours": hours},
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            return None
        await s.execute(
            text(
                "UPDATE session SET last_active_at = now() "
                "WHERE id = :id AND last_active_at < now() - interval '60 seconds'"
            ),
            {"id": session_id},
        )
    user = UserAccount(id=row["id"], email=row["email"], display_name=row["display_name"])
    return AuthSession(
        session_id=session_id,
        csrf_token=row["csrf_token"],
        user=user,
        previous_login_at=row["previous_login_at"],
    )


async def delete_session(session_id: str) -> None:
    async with system_session() as s:
        await s.execute(text("DELETE FROM session WHERE id = :id"), {"id": session_id})
