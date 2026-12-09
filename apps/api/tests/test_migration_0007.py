"""Migration 0007 (relationship integrity backstops): applies and downgrades cleanly."""

from __future__ import annotations

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0006_cp3_relationships"
THIS = "0007_cp3_relationship_integrity"
INDEX = "relationship_active_unique_idx"  # dropped again by 0016 (plan M1.4 decision 8)


async def _objects(owner_db: OwnerDB) -> set[str]:
    rows = await owner_db.fetch(
        "SELECT indexname AS name FROM pg_indexes "
        "WHERE indexname = 'relationship_active_unique_idx' "
        "UNION ALL SELECT conname FROM pg_constraint "
        "WHERE conname = 'relationship_not_self_superseded' "
        "UNION ALL SELECT tgname FROM pg_trigger WHERE tgname = 'relationship_type_immutable' "
        "UNION ALL SELECT proname FROM pg_proc "
        "WHERE proname = 'octopus_relationship_type_immutable'"
    )
    return {r["name"] for r in rows}


async def test_0007_downgrade_roundtrip(owner_db: OwnerDB, settings: Settings) -> None:
    expected = {
        "relationship_active_unique_idx",
        "relationship_not_self_superseded",
        "relationship_type_immutable",
        "octopus_relationship_type_immutable",
    }
    assert await _objects(owner_db) == expected - {INDEX}
    try:
        _alembic(settings, "downgrade", THIS)
        assert await _objects(owner_db) == expected
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _objects(owner_db) == set()
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _objects(owner_db) == expected - {INDEX}
