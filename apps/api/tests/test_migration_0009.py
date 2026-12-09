"""Migration 0009 (node.saved_as_draft): backfill from is_draft, default and downgrade."""

from __future__ import annotations

import uuid

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0008_m1_2_ontology_core"


async def _has_column(owner_db: OwnerDB) -> bool:
    rows = await owner_db.fetch(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'node' AND column_name = 'saved_as_draft'"
    )
    return bool(rows)


async def test_0009_backfill_and_downgrade_roundtrip(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt = uuid.uuid4()
    assert await _has_column(owner_db)
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert not await _has_column(owner_db)
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                    "VALUES (:ws, :nt, 'project', 'Project', :u, :u)"
                ),
                {"ws": ws, "nt": nt, "u": user},
            )
            for name, draft in (("Synthetic Draft", True), ("Synthetic Active", False)):
                await conn.execute(
                    text(
                        "INSERT INTO node (workspace_id, id, node_type_id, display_name, "
                        "is_draft, created_by, updated_by, asserted_by) "
                        "VALUES (:ws, :id, :nt, :n, :d, :u, :u, :u)"
                    ),
                    {"ws": ws, "id": uuid.uuid4(), "nt": nt, "n": name, "d": draft, "u": user},
                )
        _alembic(settings, "upgrade", "head")
        rows = await owner_db.fetch(
            "SELECT display_name, is_draft, saved_as_draft FROM node ORDER BY display_name",
            None,
            ws,
            user,
        )
        assert rows == [
            {"display_name": "Synthetic Active", "is_draft": False, "saved_as_draft": False},
            {"display_name": "Synthetic Draft", "is_draft": True, "saved_as_draft": True},
        ]
        _alembic(settings, "downgrade", PREVIOUS)
        assert not await _has_column(owner_db)
        rows = await owner_db.fetch(
            "SELECT display_name, is_draft FROM node ORDER BY display_name", None, ws, user
        )
        assert rows == [
            {"display_name": "Synthetic Active", "is_draft": False},
            {"display_name": "Synthetic Draft", "is_draft": True},
        ]
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _has_column(owner_db)
