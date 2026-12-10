"""Migration 0018: ``last_confirmed_at`` on the claim tables and the append-only
``claim_history`` (RLS table), upgrade from 0017 with seeded rows, downgrade, upgrade."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.platform.config import Settings
from tests.helpers import OwnerDB, forged_context
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0017_m1_4_associations"
CLAIM_TABLES = ("node", "relationship", "property_value")


async def _state(owner_db: OwnerDB) -> dict[str, Any]:
    [row] = await owner_db.fetch(
        "SELECT to_regclass('public.claim_history') IS NOT NULL AS exists, "
        "(SELECT count(*) FROM pg_policies WHERE tablename = 'claim_history') AS policies, "
        "(SELECT array_agg(table_name::text ORDER BY table_name) FROM information_schema.columns "
        "WHERE table_schema = 'public' AND column_name = 'last_confirmed_at') AS confirmed"
    )
    state: dict[str, Any] = {
        "policies": row["policies"],
        "confirmed": list(row["confirmed"] or []),
        "rls": False,
        "app": [],
    }
    if row["exists"]:
        [flags] = await owner_db.fetch(
            "SELECT relrowsecurity AND relforcerowsecurity AS rls FROM pg_class "
            "WHERE relname = 'claim_history'"
        )
        state["rls"] = flags["rls"]
        privileges = await owner_db.fetch(
            "SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p "
            "WHERE has_table_privilege('octopus_app', 'public.claim_history', p)"
        )
        state["app"] = [r["p"] for r in privileges]
    return state


AT_HEAD = {
    "policies": 3,
    "confirmed": ["node", "property_value", "relationship"],
    "rls": True,
    "app": ["SELECT", "INSERT"],
}
AT_PREVIOUS: dict[str, Any] = {"policies": 0, "confirmed": [], "rls": False, "app": []}


async def _seed(owner_db: OwnerDB, ws: uuid.UUID, user: uuid.UUID) -> dict[str, uuid.UUID]:
    ids = {k: uuid.uuid4() for k in ("nt", "pd", "a", "b", "pv", "rt", "rel")}
    p: dict[str, Any] = {"ws": ws, "u": user, **ids}
    async with owner_db.connect(ws, user) as conn:
        for sql in (
            "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
            "VALUES (:ws, :nt, 'person', 'Person', :u, :u)",
            "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
            "created_by, updated_by) "
            "VALUES (:ws, :pd, :nt, 'title', 'Title', 'short_text', :u, :u)",
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, claim_type, "
            "asserted_by, created_by, updated_by) "
            "VALUES (:ws, :a, :nt, 'Ada Synthetic', 'proposal', :u, :u, :u)",
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
            "created_by, updated_by) VALUES (:ws, :b, :nt, 'Bo Synthetic', :u, :u, :u)",
            "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, node_type_id, "
            "value_state, value, verification, asserted_by, created_by, updated_by) "
            "VALUES (:ws, :pv, :pd, :a, :nt, 'value', '\"Lead\"'::jsonb, 'verified', :u, :u, :u)",
            "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
            "inverse_label, created_by, updated_by) "
            "VALUES (:ws, :rt, 'knows', 'Knows', 'knows', 'known by', :u, :u)",
            "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, "
            "target_id, asserted_by, created_by, updated_by) "
            "VALUES (:ws, :rel, :rt, :a, :b, :u, :u, :u)",
        ):
            await conn.execute(text(sql), p)
    return ids


async def test_0018_upgrade_keeps_rows_downgrade_upgrade(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    assert await _state(owner_db) == AT_HEAD
    try:
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _state(owner_db) == AT_PREVIOUS
        ids = await _seed(owner_db, ws, user)
        _alembic(settings, "upgrade", "head")
        assert await _state(owner_db) == AT_HEAD
        for table in CLAIM_TABLES:
            rows = await owner_db.fetch(
                f"SELECT id, claim_type::text, verification::text, last_confirmed_at FROM {table}",
                None,
                ws,
                user,
            )
            assert rows, table
            assert all(r["last_confirmed_at"] is None for r in rows), table
        [node] = await owner_db.fetch(
            "SELECT claim_type::text AS t FROM node WHERE id = :a", {"a": ids["a"]}, ws, user
        )
        assert node["t"] == "proposal"
        [value] = await owner_db.fetch(
            "SELECT verification::text AS v FROM property_value", None, ws, user
        )
        assert value["v"] == "verified"
        # Arcs: exactly one target; the history row cascades with its claim.
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO claim_history (workspace_id, relationship_id, change, field_keys, "
                    "prior, target_version, created_by) VALUES "
                    "(:ws, :rel, 'dimension_change', '{verification}', '{}'::jsonb, 1, :u)"
                ),
                {"ws": ws, "rel": ids["rel"], "u": user},
            )
        with pytest.raises(DBAPIError, match="check constraint"):
            async with owner_db.connect(ws, user) as conn:
                await conn.execute(
                    text(
                        "INSERT INTO claim_history (workspace_id, node_id, relationship_id, "
                        "change, field_keys, prior, target_version, created_by) VALUES "
                        "(:ws, :a, :rel, 'corrected', '{}', '{}'::jsonb, 1, :u)"
                    ),
                    {"ws": ws, "a": ids["a"], "rel": ids["rel"], "u": user},
                )
        with pytest.raises(DBAPIError, match="check constraint"):
            async with owner_db.connect(ws, user) as conn:
                await conn.execute(
                    text(
                        "INSERT INTO claim_history (workspace_id, node_id, change, field_keys, "
                        "prior, target_version, created_by) VALUES "
                        "(:ws, :a, 'rewritten', '{}', '{}'::jsonb, 1, :u)"
                    ),
                    {"ws": ws, "a": ids["a"], "u": user},
                )
        # Append-only for the app role, even for a member.
        for sql in ("UPDATE claim_history SET note = 'x'", "DELETE FROM claim_history"):
            with pytest.raises(DBAPIError, match="permission denied"):
                async with forged_context(ws, user) as conn:
                    await conn.execute(text(sql))
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(text("DELETE FROM relationship WHERE id = :r"), {"r": ids["rel"]})
        rows = await owner_db.fetch("SELECT count(*) AS n FROM claim_history", None, ws, user)
        assert rows == [{"n": 0}]
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _state(owner_db) == AT_PREVIOUS
        rows = await owner_db.fetch("SELECT count(*) AS n FROM node", None, ws, user)
        assert rows == [{"n": 2}]
        _alembic(settings, "upgrade", "head")
        assert await _state(owner_db) == AT_HEAD
    finally:
        _alembic(settings, "upgrade", "head")
