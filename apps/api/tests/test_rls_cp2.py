"""CP2 isolation tests (node_type, property_def, node, property_value), run as octopus_app."""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection

from octopus.platform.db import app_engine, workspace_session
from tests.helpers import OwnerDB

TABLES = ("node_type", "property_def", "node", "property_value")


@dataclass(frozen=True)
class Seed:
    user: uuid.UUID
    ws: uuid.UUID
    node_type: uuid.UUID
    property_def: uuid.UUID
    node: uuid.UUID
    property_value: uuid.UUID

    def id_of(self, table: str) -> uuid.UUID:
        return getattr(self, table)


async def _seed(owner_db: OwnerDB, name: str, email: str) -> Seed:
    user = await owner_db.insert_user(email)
    ws = await owner_db.insert_workspace(name, user)
    ids = [uuid.uuid4() for _ in range(4)]
    nt, pd, nd, pv = ids
    p = {"ws": ws, "u": user, "nt": nt, "pd": pd, "nd": nd, "pv": pv}
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                "VALUES (:ws, :nt, 'person', 'Person', :u, :u)"
            ),
            p,
        )
        await conn.execute(
            text(
                "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
                "created_by, updated_by) "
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
                "node_type_id, value_state, value, asserted_by, created_by, updated_by) "
                "VALUES (:ws, :pv, :pd, :nd, :nt, 'value', '\"CTO\"'::jsonb, :u, :u, :u)"
            ),
            p,
        )
    return Seed(user, ws, nt, pd, nd, pv)


_INSERTS = {
    "node_type": (
        "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
        "VALUES (:ws, gen_random_uuid(), 'x', 'X', :u, :u)"
    ),
    "property_def": (
        "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
        "created_by, updated_by) VALUES (:ws, gen_random_uuid(), :nt, 'x', 'X', 'url', :u, :u)"
    ),
    "node": (
        "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
        "created_by, updated_by) VALUES (:ws, gen_random_uuid(), :nt, 'X', :u, :u, :u)"
    ),
    "property_value": (
        "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, node_type_id, "
        "value_state, value, asserted_by, created_by, updated_by) "
        "VALUES (:ws, gen_random_uuid(), :pd, :nd, :nt, 'value', '1'::jsonb, :u, :u, :u)"
    ),
}


def _forged_context(ws: uuid.UUID, user: uuid.UUID) -> AbstractAsyncContextManager[AsyncConnection]:
    """Raw app-role transaction with a forged context (workspace_session refuses non-members)."""

    @asynccontextmanager
    async def ctx() -> AsyncGenerator[AsyncConnection]:
        async with app_engine().begin() as conn:
            await conn.execute(
                text(
                    "SELECT set_config('app.workspace_id', :w, true), "
                    "set_config('app.user_id', :u, true)"
                ),
                {"w": str(ws), "u": str(user)},
            )
            yield conn

    return ctx()


@pytest.mark.parametrize("table", TABLES)
async def test_table_invisible_to_non_member_context(owner_db: OwnerDB, table: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    async with _forged_context(seed.ws, outsider) as s:
        assert (await s.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one() == 0
    with pytest.raises(DBAPIError, match="row-level security"):
        async with _forged_context(seed.ws, outsider) as s:
            await s.execute(
                text(_INSERTS[table]),
                {
                    "ws": seed.ws,
                    "u": outsider,
                    "nt": seed.node_type,
                    "pd": seed.property_def,
                    "nd": seed.node,
                },
            )


@pytest.mark.parametrize("table", TABLES)
async def test_table_cross_workspace_isolated(owner_db: OwnerDB, table: str) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    async with workspace_session(a.ws, a.user) as s:
        rows = (await s.execute(text(f"SELECT id FROM {table}"))).scalars().all()
        foreign = (
            await s.execute(text(f"SELECT id FROM {table} WHERE id = :i"), {"i": b.id_of(table)})
        ).all()
    assert rows == [a.id_of(table)]
    assert foreign == []


async def test_composite_fk_rejects_cross_workspace_reference(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    with pytest.raises(IntegrityError, match="foreign key"):
        async with owner_db.connect(a.ws, a.user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
                    "created_by, updated_by) "
                    "VALUES (:ws, gen_random_uuid(), :nt, 'X', :u, :u, :u)"
                ),
                {"ws": a.ws, "nt": b.node_type, "u": a.user},
            )


async def test_app_role_cannot_delete_claim_rows(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(DBAPIError, match="permission denied"):
        async with workspace_session(seed.ws, seed.user) as s:
            await s.execute(text("DELETE FROM property_value"))


async def test_one_active_value_per_node_and_property(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="unique"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(_INSERTS["property_value"]),
                {
                    "ws": seed.ws,
                    "u": seed.user,
                    "pd": seed.property_def,
                    "nd": seed.node,
                    "nt": seed.node_type,
                },
            )


async def test_value_state_requires_value_iff_value_state(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="check"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, "
                    "node_type_id, value_state, value, lifecycle, asserted_by, created_by, "
                    "updated_by) VALUES (:ws, gen_random_uuid(), :pd, :nd, :nt, 'empty', "
                    "'1'::jsonb, 'archived', :u, :u, :u)"
                ),
                {
                    "ws": seed.ws,
                    "u": seed.user,
                    "pd": seed.property_def,
                    "nd": seed.node,
                    "nt": seed.node_type,
                },
            )


async def _second_type_with_def(owner_db: OwnerDB, seed: Seed) -> tuple[uuid.UUID, uuid.UUID]:
    nt2, pd2 = uuid.uuid4(), uuid.uuid4()
    async with owner_db.connect(seed.ws, seed.user) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                "VALUES (:ws, :nt, 'org', 'Org', :u, :u)"
            ),
            {"ws": seed.ws, "nt": nt2, "u": seed.user},
        )
        await conn.execute(
            text(
                "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
                "created_by, updated_by) VALUES (:ws, :pd, :nt, 'size', 'Size', 'number', :u, :u)"
            ),
            {"ws": seed.ws, "pd": pd2, "nt": nt2, "u": seed.user},
        )
    return nt2, pd2


@pytest.mark.parametrize("claim_node_type", ["node_type", "def_type"])
async def test_property_value_def_must_belong_to_the_nodes_type(
    owner_db: OwnerDB, claim_node_type: str
) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    nt2, pd2 = await _second_type_with_def(owner_db, seed)
    # The node is of seed.node_type; the def belongs to nt2. Whichever type the row claims, one
    # of the two composite foreign keys rejects it.
    claimed = seed.node_type if claim_node_type == "node_type" else nt2
    with pytest.raises(IntegrityError, match="foreign key"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(_INSERTS["property_value"]),
                {"ws": seed.ws, "u": seed.user, "pd": pd2, "nd": seed.node, "nt": claimed},
            )


async def test_property_value_node_type_is_required(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="null value"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(
                    "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, "
                    "value_state, asserted_by, created_by, updated_by) VALUES (:ws, "
                    "gen_random_uuid(), :pd, :nd, 'empty', :u, :u, :u)"
                ),
                {"ws": seed.ws, "u": seed.user, "pd": seed.property_def, "nd": seed.node},
            )


async def test_workspace_has_ontology_revision_default_zero(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    rows = await owner_db.fetch(
        "SELECT ontology_revision FROM workspace WHERE id = :ws", {"ws": seed.ws}, seed.ws
    )
    assert rows[0]["ontology_revision"] == 0


_BAD_CLAIMS = {
    "assessment": "claim_type = 'assessment'",
    "pending": "lifecycle = 'pending'",
    "superseded_without_successor": "lifecycle = 'superseded'",
    "active_with_successor": "superseded_by_id = id",
}


def _bad_row_sql(table: str, override: str) -> str:
    col, _, val = override.partition(" = ")
    if table == "node":
        cols = "node_type_id, display_name"
        vals = ":nt, 'Bad'"
    else:
        cols = "property_def_id, node_id, node_type_id, value_state, value"
        vals = ":pd, :nd, :nt, 'value', '2'::jsonb"
    return (
        f"INSERT INTO {table} (workspace_id, id, {cols}, asserted_by, created_by, updated_by, "
        f"{col}) VALUES (:ws, gen_random_uuid(), {vals}, :u, :u, :u, {val})"
    )


@pytest.mark.parametrize("table", ["node", "property_value"])
@pytest.mark.parametrize("case", list(_BAD_CLAIMS))
async def test_claim_checks_reject_bad_rows(owner_db: OwnerDB, table: str, case: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    override = _BAD_CLAIMS[case]
    if case == "active_with_successor":
        override = f"superseded_by_id = '{seed.id_of(table)}'"
    with pytest.raises(IntegrityError, match="check constraint"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(_bad_row_sql(table, override)),
                {
                    "ws": seed.ws,
                    "u": seed.user,
                    "nt": seed.node_type,
                    "pd": seed.property_def,
                    "nd": seed.node,
                },
            )


@pytest.mark.parametrize(
    "override",
    ["lifecycle = 'archived'", "archived_at = now()"],
)
async def test_node_archived_check_ties_lifecycle_and_archived_at(
    owner_db: OwnerDB, override: str
) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="check constraint"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(_bad_row_sql("node", override)),
                {"ws": seed.ws, "u": seed.user, "nt": seed.node_type},
            )


@pytest.mark.parametrize("table", TABLES)
async def test_non_member_forged_update_affects_no_rows(owner_db: OwnerDB, table: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    async with _forged_context(seed.ws, outsider) as s:
        result = await s.execute(text(f"UPDATE {table} SET updated_by = :o"), {"o": outsider})
        assert result.rowcount == 0
    rows = await owner_db.fetch(f"SELECT updated_by FROM {table}", None, seed.ws, seed.user)
    assert [r["updated_by"] for r in rows] == [seed.user]


@pytest.mark.parametrize("table", TABLES)
async def test_member_cannot_move_row_to_another_workspace(owner_db: OwnerDB, table: str) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    with pytest.raises(DBAPIError, match="row-level security"):
        async with workspace_session(a.ws, a.user) as s:
            await s.execute(text(f"UPDATE {table} SET workspace_id = :b"), {"b": b.ws})
