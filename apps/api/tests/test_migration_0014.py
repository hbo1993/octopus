"""Migration 0014 (ontology rules): legacy relationship types keep CP3 duplicate behaviour."""

from __future__ import annotations

import uuid

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from octopus.platform.config import Settings
from tests.helpers import OwnerDB
from tests.test_migration_0005 import _alembic  # pyright: ignore[reportPrivateUsage]

PREVIOUS = "0013_m1_3_delete_role_check"
RT_COLUMNS = {
    "context_types",
    "max_per_source",
    "max_per_target",
    "cardinality_scope",
    "duplicate_policy",
}


async def _columns(owner_db: OwnerDB) -> set[tuple[str, str]]:
    rows = await owner_db.fetch(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE (table_name = 'relationship_type' AND column_name = ANY(:rt)) "
        "OR (table_name = 'node_type' AND column_name IN ('is_association', 'is_context_capable')) "
        "OR (table_name = 'property_def' AND column_name = 'is_temporal')",
        {"rt": sorted(RT_COLUMNS)},
    )
    return {(r["table_name"], r["column_name"]) for r in rows}


EXPECTED = {("relationship_type", c) for c in RT_COLUMNS} | {
    ("node_type", "is_association"),
    ("node_type", "is_context_capable"),
    ("property_def", "is_temporal"),
}


async def test_0014_backfills_reject_overlapping_and_round_trips(
    owner_db: OwnerDB, settings: Settings
) -> None:
    user = await owner_db.insert_user("migrator@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Migration", user)
    nt, pd, rt = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    assert await _columns(owner_db) == EXPECTED
    _alembic(settings, "downgrade", PREVIOUS)
    try:
        assert await _columns(owner_db) == set()
        async with owner_db.connect(ws, user) as conn:
            p = {"ws": ws, "u": user, "nt": nt, "pd": pd, "rt": rt}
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
                    "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
                    "inverse_label, created_by, updated_by) "
                    "VALUES (:ws, :rt, 'reports_to', 'Reports To', 'reports to', 'manages', "
                    ":u, :u)"
                ),
                p,
            )
        _alembic(settings, "upgrade", "head")
        rows = await owner_db.fetch(
            "SELECT duplicate_policy, cardinality_scope, max_per_source, max_per_target, "
            "context_types, version FROM relationship_type",
            None,
            ws,
            user,
        )
        assert rows == [
            {
                "duplicate_policy": "reject_overlapping",
                "cardinality_scope": "global",
                "max_per_source": None,
                "max_per_target": None,
                "context_types": None,
                "version": 1,
            }
        ]
        flags = await owner_db.fetch(
            "SELECT is_association, is_context_capable FROM node_type", None, ws, user
        )
        assert flags == [{"is_association": False, "is_context_capable": False}]
        temporal = await owner_db.fetch("SELECT is_temporal FROM property_def", None, ws, user)
        assert temporal == [{"is_temporal": False}]
        # New rows get the documented default.
        async with owner_db.connect(ws, user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
                    "inverse_label, created_by, updated_by) "
                    "VALUES (:ws, :id, 'leads', 'Leads', 'leads', 'led by', :u, :u)"
                ),
                {"ws": ws, "id": uuid.uuid4(), "u": user},
            )
        rows = await owner_db.fetch(
            "SELECT key, duplicate_policy FROM relationship_type ORDER BY key", None, ws, user
        )
        assert rows == [
            {"key": "leads", "duplicate_policy": "flag_overlapping"},
            {"key": "reports_to", "duplicate_policy": "reject_overlapping"},
        ]
        _alembic(settings, "downgrade", PREVIOUS)
        assert await _columns(owner_db) == set()
        rows = await owner_db.fetch(
            "SELECT key FROM relationship_type ORDER BY key", None, ws, user
        )
        assert rows == [{"key": "leads"}, {"key": "reports_to"}]
    finally:
        _alembic(settings, "upgrade", "head")
    assert await _columns(owner_db) == EXPECTED


async def test_0014_checks_reject_invalid_rules(owner_db: OwnerDB) -> None:
    user = await owner_db.insert_user("checker@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Checks", user)
    base = {
        "workspace_id": ":ws",
        "id": ":id",
        "key": "'x'",
        "label": "'X'",
        "forward_label": "'reports to'",
        "inverse_label": "'manages'",
        "created_by": ":u",
        "updated_by": ":u",
    }
    bad: list[tuple[dict[str, str], str]] = [
        ({"max_per_source": "0"}, "relationship_type_max_per_source_range"),
        ({"max_per_target": "1001"}, "relationship_type_max_per_target_range"),
        ({"cardinality_scope": "'sometimes'"}, "relationship_type_cardinality_scope_valid"),
        ({"duplicate_policy": "'never'"}, "relationship_type_duplicate_policy_valid"),
        ({"cardinality_scope": "'per_context_node'"}, "relationship_type_scope_requires_context"),
        ({"context_types": "'{}'"}, "relationship_type_context_types_size"),
        (
            {"is_symmetric": "true", "inverse_label": "'reports to'", "max_per_source": "1"},
            "relationship_type_symmetric_no_max",
        ),
    ]
    for extra, constraint in bad:
        row = base | extra
        try:
            async with owner_db.connect(ws, user) as conn:
                await conn.execute(
                    text(
                        f"INSERT INTO relationship_type ({', '.join(row)}) "
                        f"VALUES ({', '.join(row.values())})"
                    ),
                    {"ws": ws, "id": uuid.uuid4(), "u": user},
                )
        except IntegrityError as exc:
            # The named 0014 CHECK fired, not some other constraint.
            assert getattr(exc.orig, "sqlstate", None) == "23514", (extra, exc)
            assert f'"{constraint}"' in str(exc), (extra, exc)
        else:
            raise AssertionError(f"accepted: {extra}")
