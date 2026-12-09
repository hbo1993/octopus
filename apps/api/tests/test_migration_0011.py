"""Migration 0011 (archive batches, delete function): CP3 legacy backfill and round trip."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0010_distribution_downgrade"
ARCHIVED_AT = datetime(2026, 11, 1, 12, 0, tzinfo=UTC)


async def _has_batch_columns(owner_db: OwnerDB) -> bool:
    rows = await owner_db.fetch(
        "SELECT table_name FROM information_schema.columns "
        "WHERE column_name = 'archive_batch_id' AND table_name IN ('node', 'relationship')"
    )
    return len(rows) == 2


async def _has_function(owner_db: OwnerDB) -> bool:
    rows = await owner_db.fetch("SELECT 1 FROM pg_proc WHERE proname = 'octopus_delete_node'")
    return bool(rows)


async def test_0011_backfill_and_downgrade_roundtrip(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt, rt = uuid.uuid4(), uuid.uuid4()
    old, live, other = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    cascaded, untouched, own = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    assert await _has_batch_columns(owner_db) and await _has_function(owner_db)
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert not await _has_batch_columns(owner_db)
        assert not await _has_function(owner_db)
        p = {"ws": ws, "u": user, "nt": nt, "rt": rt, "at": ARCHIVED_AT}
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                    "VALUES (:ws, :nt, 'project', 'Project', :u, :u)"
                ),
                p,
            )
            await conn.execute(
                text(
                    "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
                    "inverse_label, created_by, updated_by) "
                    "VALUES (:ws, :rt, 'depends_on', 'Depends on', 'depends on', 'blocks', :u, :u)"
                ),
                p,
            )
            for nid, name, archived in (
                (old, "Synthetic Old", True),
                (live, "Synthetic Live", False),
                (other, "Synthetic Other", False),
            ):
                await conn.execute(
                    text(
                        "INSERT INTO node (workspace_id, id, node_type_id, display_name, "
                        "lifecycle, archived_at, created_by, updated_by, asserted_by) "
                        "VALUES (:ws, :id, :nt, :n, CAST(:lc AS claim_lifecycle), :arch, "
                        ":u, :u, :u)"
                    ),
                    p
                    | {
                        "id": nid,
                        "n": name,
                        "lc": "archived" if archived else "active",
                        "arch": ARCHIVED_AT if archived else None,
                    },
                )
            for rid, src, tgt, archived in (
                (cascaded, live, old, False),  # CP3 left this active next to an archived node
                (untouched, live, other, False),
                (own, old, other, True),  # archived on its own: stays out of any batch
            ):
                await conn.execute(
                    text(
                        "INSERT INTO relationship (workspace_id, id, relationship_type_id, "
                        "source_id, target_id, lifecycle, archived_at, asserted_by, created_by, "
                        "updated_by) VALUES (:ws, :id, :rt, :s, :t, "
                        "CAST(:lc AS claim_lifecycle), :arch, :u, :u, :u)"
                    ),
                    p
                    | {
                        "id": rid,
                        "s": src,
                        "t": tgt,
                        "lc": "archived" if archived else "active",
                        "arch": datetime(2026, 10, 1, tzinfo=UTC) if archived else None,
                    },
                )
        _alembic(settings, "upgrade", "head")
        nodes = {
            r["id"]: r
            for r in await owner_db.fetch("SELECT id, archive_batch_id FROM node", None, ws, user)
        }
        rels = {
            r["id"]: r
            for r in await owner_db.fetch(
                "SELECT id, lifecycle, archived_at, archive_batch_id, version FROM relationship",
                None,
                ws,
                user,
            )
        }
        batch = nodes[old]["archive_batch_id"]
        assert batch is not None
        assert nodes[live]["archive_batch_id"] is None
        assert rels[cascaded]["lifecycle"] == "archived"
        assert rels[cascaded]["archive_batch_id"] == batch
        assert rels[cascaded]["archived_at"] == ARCHIVED_AT
        assert rels[cascaded]["version"] == 2
        assert rels[untouched]["lifecycle"] == "active"
        assert rels[untouched]["archive_batch_id"] is None
        assert rels[own]["archive_batch_id"] is None

        _alembic(settings, "downgrade", PREVIOUS)
        assert not await _has_batch_columns(owner_db)
        assert not await _has_function(owner_db)
        rows = await owner_db.fetch("SELECT count(*) AS c FROM relationship", None, ws, user)
        assert rows == [{"c": 3}]
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _has_batch_columns(owner_db) and await _has_function(owner_db)
