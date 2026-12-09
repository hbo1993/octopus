"""Migration 0015 (validity): existing relationships and values read as unknown -> open."""

from __future__ import annotations

import uuid

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0014_m1_4_ontology_rules"
BOUNDS = (
    "valid_from",
    "valid_from_precision",
    "valid_from_status",
    "valid_to",
    "valid_to_precision",
    "valid_to_status",
)
EXPECTED = {("relationship", c) for c in (*BOUNDS, "validity")} | {
    ("property_value", c) for c in BOUNDS
}


async def _columns(owner_db: OwnerDB) -> set[tuple[str, str]]:
    rows = await owner_db.fetch(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE table_name IN ('relationship', 'property_value') "
        "AND (column_name LIKE 'valid\\_%' OR column_name = 'validity')"
    )
    return {(r["table_name"], r["column_name"]) for r in rows}


async def _seed(owner_db: OwnerDB, ws: uuid.UUID, user: uuid.UUID) -> None:
    nt, pd, rt, a, b = (uuid.uuid4() for _ in range(5))
    p = {"ws": ws, "u": user, "nt": nt, "pd": pd, "rt": rt, "a": a, "b": b, "pv": uuid.uuid4()}
    async with owner_db.connect(ws, user) as conn:
        for sql in (
            "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
            "VALUES (:ws, :nt, 'person', 'Person', :u, :u)",
            "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
            "created_by, updated_by) "
            "VALUES (:ws, :pd, :nt, 'title', 'Title', 'short_text', :u, :u)",
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, created_by, "
            "updated_by, asserted_by) VALUES (:ws, :a, :nt, 'Demo PM', :u, :u, :u), "
            "(:ws, :b, :nt, 'Demo FDE A', :u, :u, :u)",
            "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, node_type_id, "
            "value_state, value, created_by, updated_by, asserted_by) "
            "VALUES (:ws, :pv, :pd, :a, :nt, 'value', '\"Lead\"', :u, :u, :u)",
            "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
            "inverse_label, created_by, updated_by) "
            "VALUES (:ws, :rt, 'reports_to', 'Reports To', 'reports to', 'manages', :u, :u)",
            "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, "
            "target_id, created_by, updated_by, asserted_by) "
            "VALUES (:ws, gen_random_uuid(), :rt, :a, :b, :u, :u, :u)",
        ):
            await conn.execute(text(sql), p)


async def test_0015_existing_rows_are_unknown_to_open_and_round_trips(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    assert await _columns(owner_db) == EXPECTED
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert await _columns(owner_db) == set()
        await _seed(owner_db, ws, user)
        _alembic(settings, "upgrade", "head")
        cols = ", ".join(BOUNDS)
        for table in ("relationship", "property_value"):
            rows = await owner_db.fetch(f"SELECT {cols}, version FROM {table}", None, ws, user)
            assert rows == [
                {
                    "valid_from": None,
                    "valid_from_precision": None,
                    "valid_from_status": "unknown",
                    "valid_to": None,
                    "valid_to_precision": None,
                    "valid_to_status": "open",
                    "version": 1,
                }
            ], table
        rows = await owner_db.fetch(
            "SELECT lower_inf(validity) AS lo, upper_inf(validity) AS hi FROM relationship",
            None,
            ws,
            user,
        )
        assert rows == [{"lo": True, "hi": True}]
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _columns(owner_db) == set()
        assert len(await owner_db.fetch("SELECT id FROM relationship", None, ws, user)) == 1
        assert len(await owner_db.fetch("SELECT id FROM property_value", None, ws, user)) == 1
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _columns(owner_db) == EXPECTED


async def test_0015_checks_keep_status_and_dates_consistent(owner_db: OwnerDB) -> None:
    user = await owner_db.insert_user("checker@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Checks", user)
    await _seed(owner_db, ws, user)
    bad = (
        "valid_from_status = 'known'",  # known without a date
        "valid_from = '2026-03-01', valid_from_precision = 'month'",  # date while unknown
        "valid_to_status = 'unknown', valid_to = '2026-03-31', valid_to_precision = 'month'",
        "valid_to_status = 'known', valid_to = '2026-03-31'",  # no precision
        "valid_from_status = 'later'",
        "valid_to_status = 'known', valid_to = '2026-03-31', valid_to_precision = 'week'",
        # from after to
        "valid_from_status = 'known', valid_from = '2026-05-01', valid_from_precision = 'day', "
        "valid_to_status = 'known', valid_to = '2026-04-30', valid_to_precision = 'day'",
    )
    for table in ("relationship", "property_value"):
        for assignment in bad:
            try:
                async with owner_db.connect(ws, user) as conn:
                    await conn.execute(text(f"UPDATE {table} SET {assignment}"))
            except IntegrityError as exc:
                assert getattr(exc.orig, "sqlstate", None) == "23514", (table, assignment, exc)
            else:
                raise AssertionError(f"accepted on {table}: {assignment}")
