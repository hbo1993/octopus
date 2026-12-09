"""Migration 0005 (property_value.node_type_id): backfill, constraints and a working downgrade."""

from __future__ import annotations

import os
import subprocess
import sys
import uuid

import pytest
from sqlalchemy import text

from octopus.platform.config import Settings
from tests.conftest import API_DIR
from tests.helpers import OwnerDB

PREVIOUS = "0004_audit_field_keys"


def _alembic(settings: Settings, *args: str) -> None:
    env = {**os.environ, "OCTOPUS_DATABASE_URL_MIGRATOR": settings.test_database_url_migrator}
    subprocess.run(  # noqa: S603 - fixed argv
        [sys.executable, "-m", "alembic", *args], cwd=API_DIR, env=env, check=True
    )


async def _constraint_names(owner_db: OwnerDB, table: str) -> set[str]:
    rows = await owner_db.fetch(
        "SELECT conname FROM pg_constraint WHERE conrelid = CAST(:t AS regclass)", {"t": table}
    )
    return {r["conname"] for r in rows}


async def test_backfill_and_downgrade_roundtrip(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt, pd, node, pv = (uuid.uuid4() for _ in range(4))
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        async with owner_db.connect(ws, user) as conn:
            assert (
                await conn.execute(
                    text(
                        "SELECT count(*) FROM information_schema.columns "
                        "WHERE table_name = 'property_value' AND column_name = 'node_type_id'"
                    )
                )
            ).scalar_one() == 0
            p = {"ws": ws, "u": user, "nt": nt, "pd": pd, "nd": node, "pv": pv}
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
            await conn.execute(
                text(
                    "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
                    "created_by, updated_by) VALUES (:ws, :nd, :nt, 'Ada Synthetic', :u, :u, :u)"
                ),
                p,
            )
            await conn.execute(
                text(
                    "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, "
                    "value_state, value, asserted_by, created_by, updated_by) "
                    "VALUES (:ws, :pv, :pd, :nd, 'value', '\"CTO\"'::jsonb, :u, :u, :u)"
                ),
                p,
            )
        _alembic(settings, "upgrade", "head")
        rows = await owner_db.fetch(
            "SELECT node_type_id FROM property_value WHERE id = :pv", {"pv": pv}, ws, user
        )
        assert rows == [{"node_type_id": nt}]  # backfilled from the node
        names = await _constraint_names(owner_db, "property_value")
        assert {"property_value_node_type_fk", "property_value_def_type_fk"} <= names
        # Row-level security is still forced on both tables touched by the backfill.
        forced = await owner_db.fetch(
            "SELECT relname, relforcerowsecurity FROM pg_class "
            "WHERE relname IN ('node', 'property_value')"
        )
        assert all(r["relforcerowsecurity"] for r in forced)
        # Downgrade with data present restores the 0003 shape and keeps the rows.
        _alembic(settings, "downgrade", PREVIOUS)
        names = await _constraint_names(owner_db, "property_value")
        assert not {"property_value_node_type_fk", "property_value_def_type_fk"} & names
        assert {
            "property_value_workspace_id_node_id_fkey",
            "property_value_workspace_id_property_def_id_fkey",
        } <= names
        assert len(await owner_db.fetch("SELECT id FROM property_value", None, ws, user)) == 1
    finally:
        _alembic(settings, "upgrade", "head")
    assert "property_value_def_type_fk" in await _constraint_names(owner_db, "property_value")


@pytest.mark.parametrize("table", ["node", "property_def"])
async def test_composite_unique_constraints_exist(owner_db: OwnerDB, table: str) -> None:
    rows = await owner_db.fetch(
        "SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint "
        "WHERE conrelid = CAST(:t AS regclass) AND contype = 'u'",
        {"t": table},
    )
    assert any("(workspace_id, id, node_type_id)" in r["d"] for r in rows)
