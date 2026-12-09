"""Migration 0016: context node column, delete function, unique index replaced by the checker."""

from __future__ import annotations

import subprocess
import uuid

import pytest
from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0015_m1_4_validity"


async def _state(owner_db: OwnerDB) -> dict[str, bool]:
    [row] = await owner_db.fetch(
        "SELECT "
        "EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'relationship' "
        "AND column_name = 'context_node_id') AS context_column, "
        "EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'relationship_context_idx') "
        "AS context_index, "
        "EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'relationship_active_unique_idx') "
        "AS unique_index, "
        "EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'octopus_delete_relationship') "
        "AS delete_function"
    )
    return dict(row)


AT_HEAD = {
    "context_column": True,
    "context_index": True,
    "unique_index": False,
    "delete_function": True,
}
AT_PREVIOUS = {
    "context_column": False,
    "context_index": False,
    "unique_index": True,
    "delete_function": False,
}


async def _seed(owner_db: OwnerDB, ws: uuid.UUID, user: uuid.UUID, pairs: int) -> None:
    """Two people and ``pairs`` active relationships between them of one type."""
    nt, rt, a, b = (uuid.uuid4() for _ in range(4))
    p = {"ws": ws, "u": user, "nt": nt, "rt": rt, "a": a, "b": b}
    async with owner_db.connect(ws, user) as conn:
        for sql in (
            "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
            "VALUES (:ws, :nt, 'person', 'Person', :u, :u)",
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, created_by, "
            "updated_by, asserted_by) VALUES (:ws, :a, :nt, 'Demo PM', :u, :u, :u), "
            "(:ws, :b, :nt, 'Demo FDE A', :u, :u, :u)",
            "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
            "inverse_label, created_by, updated_by) "
            "VALUES (:ws, :rt, 'reports_to', 'Reports To', 'reports to', 'manages', :u, :u)",
        ):
            await conn.execute(text(sql), p)
        for _ in range(pairs):
            await conn.execute(
                text(
                    "INSERT INTO relationship (workspace_id, id, relationship_type_id, "
                    "source_id, target_id, created_by, updated_by, asserted_by) "
                    "VALUES (:ws, gen_random_uuid(), :rt, :a, :b, :u, :u, :u)"
                ),
                p,
            )


async def test_0016_upgrade_downgrade_upgrade_keeps_relationships(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    assert await _state(owner_db) == AT_HEAD
    await _seed(owner_db, ws, user, pairs=1)
    try:
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _state(owner_db) == AT_PREVIOUS
        assert len(await owner_db.fetch("SELECT id FROM relationship", None, ws, user)) == 1
        _alembic(settings, "upgrade", "head")
        assert await _state(owner_db) == AT_HEAD
        rows = await owner_db.fetch("SELECT context_node_id FROM relationship", None, ws, user)
        assert rows == [{"context_node_id": None}]
    finally:
        _alembic(settings, "upgrade", "head")


async def test_0016_downgrade_refuses_active_same_pair_rows(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    await _seed(owner_db, ws, user, pairs=2)  # legitimate at head (e.g. two periods)
    try:
        with pytest.raises(subprocess.CalledProcessError):
            _alembic(settings, "downgrade", PREVIOUS)
        assert await _state(owner_db) == AT_HEAD  # the failed downgrade changed nothing
        assert len(await owner_db.fetch("SELECT id FROM relationship", None, ws, user)) == 2
    finally:
        _alembic(settings, "upgrade", "head")
