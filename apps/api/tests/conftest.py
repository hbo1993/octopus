from __future__ import annotations

import os
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from octopus.main import create_app
from octopus.modules.identity.deps import CSRF_HEADER
from octopus.modules.identity.sessions import SESSION_COOKIE, create_session, upsert_user
from octopus.platform import db
from octopus.platform.config import Settings, configure_settings
from tests.helpers import OwnerDB, make_owner_db

API_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session")
def settings() -> Settings:
    base = Settings()
    s = base.model_copy(
        update={
            "environment": "test",
            "llm": "fake",
            "anthropic_api_key": None,
            "anthropic_model": None,
            "database_url_app": base.test_database_url_app,
            "database_url_migrator": base.test_database_url_migrator,
            "workspace_creators": ["*"],
        }
    )
    configure_settings(s)
    return s


@pytest.fixture(scope="session", autouse=True)
def migrated_db(settings: Settings) -> None:
    """Migrate octopus_test from scratch once per session (downgrade then upgrade)."""
    env = {**os.environ, "OCTOPUS_DATABASE_URL_MIGRATOR": settings.test_database_url_migrator}
    for args in (("downgrade", "base"), ("upgrade", "head")):
        subprocess.run(  # noqa: S603 - fixed argv
            [sys.executable, "-m", "alembic", *args], cwd=API_DIR, env=env, check=True
        )


@pytest.fixture(scope="session")
async def app_engine(settings: Settings, migrated_db: None) -> AsyncIterator[None]:
    db.configure(settings.database_url_app)
    yield
    await db.dispose()


@pytest.fixture(scope="session")
async def owner_db(settings: Settings, migrated_db: None) -> AsyncIterator[OwnerDB]:
    owner = make_owner_db(settings.test_database_url_migrator)
    yield owner
    await owner.engine.dispose()


@pytest.fixture(autouse=True)
async def clean_db(owner_db: OwnerDB, app_engine: None, settings: Settings) -> None:
    configure_settings(settings)
    await owner_db.reset()


@dataclass(frozen=True)
class SignedInUser:
    user_id: uuid.UUID
    email: str
    cookie: str
    csrf: str

    @property
    def cookies(self) -> dict[str, str]:
        """Session cookie only (no CSRF header) — sent as a raw Cookie header."""
        return {"Cookie": f"{SESSION_COOKIE}={self.cookie}"}

    @property
    def headers(self) -> dict[str, str]:
        """Session cookie plus the double-submit CSRF header."""
        return {**self.cookies, CSRF_HEADER: self.csrf}


async def create_test_session(email: str, display_name: str | None = None) -> SignedInUser:
    """Signs a synthetic user in without the IdP (same upsert + session code as the callback)."""
    user_id = await upsert_user(
        issuer="http://localhost:8080/default",
        subject=email.split("@")[0],
        email=email,
        display_name=display_name or email.split("@")[0].title(),
    )
    cookie, csrf = await create_session(user_id)
    return SignedInUser(user_id=user_id, email=email, cookie=cookie, csrf=csrf)


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        yield c
