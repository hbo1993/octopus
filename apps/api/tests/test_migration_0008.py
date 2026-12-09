"""Migration 0008 (property_def distribution_default and default_value): defaults and downgrade."""

from __future__ import annotations

import uuid

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0007_cp3_relationship_integrity"
NEW_COLUMNS = {"distribution_default", "default_value"}


async def _new_columns(owner_db: OwnerDB) -> set[str]:
    rows = await owner_db.fetch(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'property_def' AND column_name = ANY(:cols)",
        {"cols": sorted(NEW_COLUMNS)},
    )
    return {r["column_name"] for r in rows}


async def test_0008_defaults_and_downgrade_roundtrip(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt, pd = uuid.uuid4(), uuid.uuid4()
    assert await _new_columns(owner_db) == NEW_COLUMNS
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert await _new_columns(owner_db) == set()
        async with owner_db.connect(ws, user) as conn:
            p = {"ws": ws, "u": user, "nt": nt, "pd": pd}
            await conn.execute(
                text(
                    "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                    "VALUES (:ws, :nt, 'person', 'Person', :u, :u)"
                ),
                p,
            )
            await conn.execute(
                text(
                    "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, "
                    "datatype, created_by, updated_by) "
                    "VALUES (:ws, :pd, :nt, 'title', 'Title', 'short_text', :u, :u)"
                ),
                p,
            )
        _alembic(settings, "upgrade", "head")
        rows = await owner_db.fetch(
            "SELECT key, distribution_default::text AS dist, default_value FROM property_def",
            None,
            ws,
            user,
        )
        assert rows == [{"key": "title", "dist": "standard", "default_value": None}]
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _new_columns(owner_db) == set()
        rows = await owner_db.fetch("SELECT key FROM property_def", None, ws, user)
        assert rows == [{"key": "title"}]
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _new_columns(owner_db) == NEW_COLUMNS
