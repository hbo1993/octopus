"""Database engines and RLS-scoped sessions.

Every application transaction runs as octopus_app and sets `app.workspace_id` and `app.user_id`
with `set_config(name, :value, true)` (bound parameters, transaction-local) so RLS applies even
if a query forgets its workspace filter.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from octopus.platform.errors import NotFound

_engine: AsyncEngine | None = None

# Every transaction also pins TimeZone to UTC, so current_date (business validity "ended", plan
# M1.4 decision 5) and any timestamp formatting agree whatever the server or role default is.
_SET_CONTEXT = text(
    "SELECT set_config('app.workspace_id', :workspace_id, true), "
    "set_config('app.user_id', :user_id, true), "
    "set_config('TimeZone', 'UTC', true)"
)
_IS_MEMBER = text("SELECT octopus_is_member(CAST(:workspace_id AS uuid), CAST(:user_id AS uuid))")
_SET_WORKSPACE = text("SELECT set_config('app.workspace_id', :workspace_id, true)")


def configure(url: str) -> AsyncEngine:
    """(Re)configure the application engine. Must connect as a non-owner, non-BYPASSRLS role."""
    global _engine
    _engine = create_async_engine(url, pool_pre_ping=True, hide_parameters=True)
    return _engine


def app_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        from octopus.platform.config import get_settings

        _engine = create_async_engine(
            get_settings().database_url_app, pool_pre_ping=True, hide_parameters=True
        )
    return _engine


async def dispose() -> None:
    global _engine
    if _engine is not None:
        await _engine.dispose()
        _engine = None


@asynccontextmanager
async def workspace_session(
    workspace_id: UUID | None, user_id: UUID, *, stable_snapshot: bool = False
) -> AsyncGenerator[AsyncSession]:
    """One transaction with the RLS context set. Commits on success, rolls back on error.

    A workspace context is accepted only for a verified member of that workspace (NotFound
    otherwise, identical to a missing workspace). `workspace_id=None` is the user-level context
    (own memberships only) used for listing and workspace creation.
    """
    async with AsyncSession(app_engine(), expire_on_commit=False) as session, session.begin():
        if stable_snapshot:
            await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"))
        params = {
            "workspace_id": str(workspace_id) if workspace_id else "",
            "user_id": str(user_id),
        }
        await session.execute(_SET_CONTEXT, params)
        if workspace_id is not None and not (await session.execute(_IS_MEMBER, params)).scalar():
            raise NotFound()
        yield session


async def set_workspace_context(session: AsyncSession, workspace_id: UUID) -> None:
    """Switch the transaction's workspace context (used only by workspace creation)."""
    await session.execute(_SET_WORKSPACE, {"workspace_id": str(workspace_id)})


async def current_workspace_context(session: AsyncSession) -> UUID | None:
    value = (
        await session.execute(text("SELECT NULLIF(current_setting('app.workspace_id', true), '')"))
    ).scalar_one_or_none()
    return UUID(str(value)) if value else None


@asynccontextmanager
async def system_session() -> AsyncGenerator[AsyncSession]:
    """Transaction without workspace context: tenant tables return no rows (fail closed).

    Use only for non-tenant tables (user_account, session).
    """
    async with AsyncSession(app_engine(), expire_on_commit=False) as session, session.begin():
        await session.execute(_SET_CONTEXT, {"workspace_id": "", "user_id": ""})
        yield session
