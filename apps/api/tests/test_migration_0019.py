"""Migration 0019: ``evidence`` and ``evidence_link`` (append-only RLS tables) and the two delete
functions replaced with orphan-evidence cleanup; downgrade restores the 0013/0016 bodies."""

from __future__ import annotations

import importlib.util
import uuid
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.platform.config import Settings
from tests.helpers import OwnerDB, forged_context
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0018_m1_6_claims"
TABLES = ("evidence", "evidence_link")
FUNCTIONS = ("octopus_delete_node(uuid)", "octopus_delete_relationship(uuid)")
EXPECTED_PRIVILEGES = {
    "owner": "octopus_owner",
    "prosecdef": True,
    "config": '{"search_path=pg_catalog, pg_temp"}',
    "app_exec": True,
    "public_exec": False,
}


async def _tables(owner_db: OwnerDB) -> dict[str, Any]:
    state: dict[str, Any] = {}
    for table in TABLES:
        [row] = await owner_db.fetch(
            "SELECT to_regclass(:t) IS NOT NULL AS exists", {"t": f"public.{table}"}
        )
        if not row["exists"]:
            state[table] = None
            continue
        [flags] = await owner_db.fetch(
            "SELECT relrowsecurity AND relforcerowsecurity AS rls, "
            "(SELECT count(*) FROM pg_policies WHERE tablename = :t) AS policies "
            "FROM pg_class WHERE relname = :t",
            {"t": table},
        )
        privileges = await owner_db.fetch(
            "SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p "
            "WHERE has_table_privilege('octopus_app', :t, p)",
            {"t": f"public.{table}"},
        )
        state[table] = {
            "rls": flags["rls"],
            "policies": flags["policies"],
            "app": [r["p"] for r in privileges],
        }
    return state


AT_HEAD = {t: {"rls": True, "policies": 3, "app": ["SELECT", "INSERT"]} for t in TABLES}
AT_PREVIOUS: dict[str, Any] = dict.fromkeys(TABLES)


async def _definition(owner_db: OwnerDB, function: str) -> str:
    [row] = await owner_db.fetch(
        "SELECT pg_get_functiondef(CAST(:f AS regprocedure)) AS d", {"f": f"public.{function}"}
    )
    return str(row["d"])


def _body(definition: str) -> str:
    """The text between the dollar quotes (pg_get_functiondef normalizes only the header)."""
    return definition.split("$function$")[1]


async def _privileges(owner_db: OwnerDB, function: str) -> dict[str, object]:
    [row] = await owner_db.fetch(
        "SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig::text AS config, "
        "has_function_privilege('octopus_app', p.oid, 'EXECUTE') AS app_exec, "
        "has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec "
        "FROM pg_proc p WHERE p.oid = CAST(:f AS regprocedure)",
        {"f": f"public.{function}"},
    )
    return row


def _source_body(sql: str) -> str:
    """The function body as written in an earlier migration (between its ``AS $$`` quotes)."""
    return sql.split("$$")[1]


VERSIONS = Path(__file__).resolve().parents[1] / "migrations" / "versions"


def _migration(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _previous_bodies() -> dict[str, str]:
    m13: Any = _migration("0013_m1_3_delete_role_check")
    m16: Any = _migration("0016_m1_4_context_delete_rules")
    node_sql: str = m13._function(m13._MEMBER_CHECK + m13._ROLE_CHECK)
    return {FUNCTIONS[0]: _source_body(node_sql), FUNCTIONS[1]: _source_body(m16._FUNCTION_SQL)}


async def test_0019_tables_functions_downgrade_upgrade(
    owner_db: OwnerDB, settings: Settings
) -> None:
    assert await _tables(owner_db) == AT_HEAD
    heads = {f: await _definition(owner_db, f) for f in FUNCTIONS}
    for function, definition in heads.items():
        assert "public.evidence" in definition, function
        assert "'editor'" in definition and "octopus_is_member" in definition, function
        assert await _privileges(owner_db, function) == EXPECTED_PRIVILEGES, function
    previous_bodies = _previous_bodies()
    try:
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _tables(owner_db) == AT_PREVIOUS
        for function in FUNCTIONS:
            definition = await _definition(owner_db, function)
            assert _body(definition) == previous_bodies[function], function
            assert await _privileges(owner_db, function) == EXPECTED_PRIVILEGES, function
        _alembic(settings, "upgrade", "head")
        assert await _tables(owner_db) == AT_HEAD
        for function in FUNCTIONS:
            assert await _definition(owner_db, function) == heads[function], function
    finally:
        _alembic(settings, "upgrade", "head")


async def test_0019_app_role_is_append_only(owner_db: OwnerDB) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    ids = {k: uuid.uuid4() for k in ("nt", "a", "b", "e")}
    p: dict[str, Any] = {"ws": ws, "u": user, **ids}
    async with owner_db.connect(ws, user) as conn:
        for sql in (
            "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
            "VALUES (:ws, :nt, 'person', 'Person', :u, :u)",
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
            "created_by, updated_by) VALUES (:ws, :a, :nt, 'Ada Synthetic', :u, :u, :u)",
            "INSERT INTO evidence (workspace_id, id, source_type, title, created_by) "
            "VALUES (:ws, :e, 'note', 'Synthetic note', :u)",
            "INSERT INTO evidence_link (workspace_id, evidence_id, node_id, created_by) "
            "VALUES (:ws, :e, :a, :u)",
        ):
            await conn.execute(text(sql), p)
    for sql in (
        "UPDATE evidence SET title = 'x'",
        "DELETE FROM evidence",
        "UPDATE evidence_link SET node_id = node_id",
        "DELETE FROM evidence_link",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with forged_context(ws, user) as conn:
                await conn.execute(text(sql))
    # Exactly one arc; an empty evidence item is refused by the database too.
    for sql in (
        "INSERT INTO evidence_link (workspace_id, evidence_id, created_by) VALUES (:ws, :e, :u)",
        "INSERT INTO evidence (workspace_id, source_type, created_by) VALUES (:ws, 'note', :u)",
        "INSERT INTO evidence (workspace_id, source_type, title, created_by) "
        "VALUES (:ws, 'rumour', 'x', :u)",
    ):
        with pytest.raises(DBAPIError, match="check constraint"):
            async with owner_db.connect(ws, user) as conn:
                await conn.execute(text(sql), p)
    # The app role may only insert rows naming itself.
    other = await owner_db.insert_user("other@synthetic.test")
    with pytest.raises(DBAPIError, match="row-level security"):
        async with forged_context(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO evidence (workspace_id, source_type, title, created_by) "
                    "VALUES (:ws, 'note', 'Forged', :o)"
                ),
                {"ws": ws, "o": other},
            )
