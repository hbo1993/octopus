"""Migration 0012 (node_alias, octopus_name_key): round trip on seeded nodes."""

from __future__ import annotations

import uuid

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0011_m1_3_archive_delete"


async def _has_alias_objects(owner_db: OwnerDB) -> bool:
    table = await owner_db.fetch("SELECT to_regclass('public.node_alias') IS NOT NULL AS t")
    fn = await owner_db.fetch("SELECT 1 FROM pg_proc WHERE proname = 'octopus_name_key'")
    idx = await owner_db.fetch("SELECT 1 FROM pg_class WHERE relname = 'node_name_key_idx'")
    present = [bool(table[0]["t"]), bool(fn), bool(idx)]
    assert len(set(present)) == 1, present  # all or nothing
    return present[0]


async def _nodes(owner_db: OwnerDB, ws: uuid.UUID, user: uuid.UUID) -> list[dict[str, object]]:
    return await owner_db.fetch(
        "SELECT id, display_name, version, lifecycle, updated_at FROM node ORDER BY id",
        None,
        ws,
        user,
    )


async def test_0012_upgrade_downgrade_upgrade(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt = uuid.uuid4()
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                "VALUES (:ws, :nt, 'person', 'Person', :u, :u)"
            ),
            {"ws": ws, "nt": nt, "u": user},
        )
        for name in ("Synthetic One", "  Synthetic   Two "):
            await conn.execute(
                text(
                    "INSERT INTO node (workspace_id, id, node_type_id, display_name, "
                    "created_by, updated_by, asserted_by) "
                    "VALUES (:ws, gen_random_uuid(), :nt, :n, :u, :u, :u)"
                ),
                {"ws": ws, "nt": nt, "n": name, "u": user},
            )
    before = await _nodes(owner_db, ws, user)
    assert await _has_alias_objects(owner_db)
    rows = await owner_db.fetch("SELECT octopus_name_key('  Demo \t  PM ') AS k")
    assert rows == [{"k": "demo pm"}]

    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert not await _has_alias_objects(owner_db)
        assert await _nodes(owner_db, ws, user) == before
        _alembic(settings, "upgrade", "head")
        assert await _has_alias_objects(owner_db)
        assert await _nodes(owner_db, ws, user) == before
    finally:
        _alembic(settings, "upgrade", "head")
