"""Migration 0013 (editor role check in octopus_delete_node): round trip restores the 0011 body."""

from __future__ import annotations

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0012_m1_3_aliases"


async def _definition(owner_db: OwnerDB) -> str:
    [row] = await owner_db.fetch(
        "SELECT pg_get_functiondef('public.octopus_delete_node(uuid)'::regprocedure) AS d"
    )
    return str(row["d"])


async def _privileges(owner_db: OwnerDB) -> dict[str, object]:
    [row] = await owner_db.fetch(
        "SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig::text AS config, "
        "has_function_privilege('octopus_app', p.oid, 'EXECUTE') AS app_exec, "
        "has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec "
        "FROM pg_proc p WHERE p.oid = 'public.octopus_delete_node(uuid)'::regprocedure"
    )
    return row


async def test_0013_adds_role_check_and_downgrade_restores_0011(
    owner_db: OwnerDB, settings: Settings
) -> None:
    expected = {
        "owner": "octopus_owner",
        "prosecdef": True,
        "config": '{"search_path=pg_catalog, pg_temp"}',
        "app_exec": True,
        "public_exec": False,
    }
    head = await _definition(owner_db)
    assert "'editor'" in head and "'admin'" in head and "octopus_is_member" in head
    assert await _privileges(owner_db) == expected
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        previous = await _definition(owner_db)
        assert "'editor'" not in previous and "octopus_is_member" in previous
        assert await _privileges(owner_db) == expected
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _definition(owner_db) == head
