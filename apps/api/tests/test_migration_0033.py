"""Migration 0033 (remove distribution): schema objects are gone, stored items are cleaned, and
the downgrade restores the columns with the default ``standard`` (values are not restored)."""

from __future__ import annotations

import json

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0032_bootstrap_runs"
COLUMNS = {
    ("node", "distribution"),
    ("relationship", "distribution"),
    ("property_value", "distribution"),
    ("evidence", "distribution"),
    ("change_set", "distribution"),
    ("bootstrap_run", "distribution"),
    ("node_type", "distribution_default"),
    ("property_def", "distribution_default"),
    ("relationship_type", "distribution_default"),
}


async def _present(owner_db: OwnerDB) -> tuple[set[tuple[str, str]], bool, bool]:
    columns = await owner_db.fetch(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE column_name IN ('distribution', 'distribution_default')"
    )
    enum = await owner_db.fetch("SELECT 1 FROM pg_type WHERE typname = 'distribution'")
    table = await owner_db.fetch(
        "SELECT 1 FROM pg_class WHERE relname = 'distribution_default_downgrade'"
    )
    return {(c["table_name"], c["column_name"]) for c in columns}, bool(enum), bool(table)


async def test_0033_distribution_is_gone_and_downgrade_restores_defaults(
    owner_db: OwnerDB, settings: Settings
) -> None:
    assert await _present(owner_db) == (set(), False, False)
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert await _present(owner_db) == (COLUMNS, True, True)
        items = [
            {"id": "a", "action": "create_relationship", "distribution": None},
            {
                "id": "b",
                "action": "create_node",
                "node": {"display_name": "X", "distribution": "internal_only"},
            },
        ]
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO change_set (workspace_id, proposed_by, ontology_revision, source, "
                    "distribution, title, items, labels) VALUES (:ws, :u, 1, 'manual', "
                    "'internal_only', 'Synthetic', CAST(:items AS jsonb), '{}'::jsonb)"
                ),
                {"ws": ws, "u": user, "items": json.dumps(items)},
            )
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _present(owner_db) == (set(), False, False)
    rows = await owner_db.fetch("SELECT items FROM change_set", None, ws, user)
    assert rows == [
        {
            "items": [
                {"id": "a", "action": "create_relationship"},
                {"id": "b", "action": "create_node", "node": {"display_name": "X"}},
            ]
        }
    ]
