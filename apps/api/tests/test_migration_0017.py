"""Migration 0017: association participant definitions (RLS table), upgrade/downgrade/upgrade."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import text

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0016_m1_4_context_delete_rules"


async def _state(owner_db: OwnerDB) -> dict[str, Any]:
    [row] = await owner_db.fetch(
        "SELECT to_regclass('public.association_participant_def') IS NOT NULL AS exists, "
        "(SELECT count(*) FROM pg_policies WHERE tablename = 'association_participant_def') "
        "AS policies"
    )
    state: dict[str, Any] = {"table_with_rls": False, "policies": row["policies"]}
    if row["exists"]:
        [flags] = await owner_db.fetch(
            "SELECT relrowsecurity AND relforcerowsecurity AS rls, "
            "has_table_privilege('octopus_app', 'public.association_participant_def', 'DELETE') "
            "AS app_can_delete FROM pg_class WHERE relname = 'association_participant_def'"
        )
        state["table_with_rls"] = flags["rls"]
        state["app_can_delete"] = flags["app_can_delete"]
    else:
        state["app_can_delete"] = False
    return state


AT_HEAD = {"table_with_rls": True, "policies": 4, "app_can_delete": False}
AT_PREVIOUS = {"table_with_rls": False, "policies": 0, "app_can_delete": False}


async def _seed(owner_db: OwnerDB, ws: uuid.UUID, user: uuid.UUID) -> None:
    p = {"ws": ws, "u": user, "nt": uuid.uuid4(), "rt": uuid.uuid4()}
    async with owner_db.connect(ws, user) as conn:
        for sql in (
            "INSERT INTO node_type (workspace_id, id, key, label, is_association, created_by, "
            "updated_by) VALUES (:ws, :nt, 'assignment', 'Assignment', true, :u, :u)",
            "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
            "inverse_label, created_by, updated_by) "
            "VALUES (:ws, :rt, 'assigned_person', 'Assigned Person', 'assigns', 'assigned', "
            ":u, :u)",
            "INSERT INTO association_participant_def (workspace_id, node_type_id, role_key, label, "
            "relationship_type_id, display_slot, created_by, updated_by) "
            "VALUES (:ws, :nt, 'assignee', 'Assignee', :rt, 1, :u, :u)",
        ):
            await conn.execute(text(sql), p)


async def test_0017_upgrade_downgrade_upgrade(owner_db: OwnerDB, settings: Settings) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    assert await _state(owner_db) == AT_HEAD
    await _seed(owner_db, ws, user)
    try:
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _state(owner_db) == AT_PREVIOUS
        # The node type and relationship type survive; only the definitions go.
        rows = await owner_db.fetch("SELECT key FROM node_type", None, ws, user)
        assert rows == [{"key": "assignment"}]
        _alembic(settings, "upgrade", "head")
        assert await _state(owner_db) == AT_HEAD
        rows = await owner_db.fetch(
            "SELECT count(*) AS n FROM association_participant_def", None, ws, user
        )
        assert rows == [{"n": 0}]
    finally:
        _alembic(settings, "upgrade", "head")
