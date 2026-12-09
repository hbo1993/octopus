"""Migration 0010 (distribution_default_downgrade): append-only for the app, RLS, downgrade."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.platform.config import Settings
from octopus.platform.db import app_engine
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0009_node_saved_as_draft"
TABLE = "distribution_default_downgrade"


async def _has_table(owner_db: OwnerDB) -> bool:
    rows = await owner_db.fetch(
        "SELECT table_name FROM information_schema.tables WHERE table_name = :t", {"t": TABLE}
    )
    return bool(rows)


async def _app_exec(sql: str, ws: uuid.UUID, uid: uuid.UUID) -> int:
    async with app_engine().connect() as conn, conn.begin():
        await conn.execute(
            text(
                "SELECT set_config('app.workspace_id', :ws, true), "
                "set_config('app.user_id', :uid, true)"
            ),
            {"ws": str(ws), "uid": str(uid)},
        )
        return (await conn.execute(text(sql))).rowcount


async def test_0010_app_is_append_only_and_downgrade_roundtrip(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    assert await _has_table(owner_db)
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                f"INSERT INTO {TABLE} (workspace_id, definition_kind, definition_id, reason, "
                "actor_id) VALUES (:ws, 'node_type', :d, 'Synthetic reason', :u)"
            ),
            {"ws": ws, "d": uuid.uuid4(), "u": user},
        )
    # octopus_app has SELECT and INSERT only: governance records are append-only.
    for sql in (f"UPDATE {TABLE} SET reason = 'x'", f"DELETE FROM {TABLE}"):
        with pytest.raises(DBAPIError):
            await _app_exec(sql, ws, user)
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert not await _has_table(owner_db)
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _has_table(owner_db)
