"""Alembic environment: connects as octopus_migrator and runs DDL as octopus_owner."""

from __future__ import annotations

import asyncio

from alembic import context
from sqlalchemy import text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine

from octopus.platform.config import Settings


def _run(connection: Connection) -> None:
    # Every object is created and owned by octopus_owner (NOLOGIN), never by the login role.
    connection.execute(text("SET ROLE octopus_owner"))
    context.configure(connection=connection, target_metadata=None, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()


async def _run_online() -> None:
    engine = create_async_engine(Settings().database_url_migrator, hide_parameters=True)
    async with engine.connect() as conn:
        await conn.run_sync(_run)
        await conn.commit()
    await engine.dispose()


if context.is_offline_mode():
    raise SystemExit("Offline mode is not supported; run against a database.")
asyncio.run(_run_online())
