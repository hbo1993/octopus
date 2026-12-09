"""CP3 isolation and integrity tests (relationship_type, relationship), run as octopus_app."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from octopus.platform.db import workspace_session
from tests.helpers import OwnerDB, forged_context

TABLES = ("relationship_type", "relationship", "association_participant_def")


@dataclass(frozen=True)
class Seed:
    user: uuid.UUID
    ws: uuid.UUID
    node_type: uuid.UUID
    node_a: uuid.UUID
    node_b: uuid.UUID
    relationship_type: uuid.UUID
    relationship: uuid.UUID
    association_participant_def: uuid.UUID

    def id_of(self, table: str) -> uuid.UUID:
        return getattr(self, table)


async def _seed(owner_db: OwnerDB, name: str, email: str) -> Seed:
    user = await owner_db.insert_user(email)
    ws = await owner_db.insert_workspace(name, user)
    nt, na, nb, rt, rel, apd = (uuid.uuid4() for _ in range(6))
    p = {"ws": ws, "u": user, "nt": nt, "na": na, "nb": nb, "rt": rt, "rel": rel, "apd": apd}
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                "VALUES (:ws, :nt, 'person', 'Person', :u, :u)"
            ),
            p,
        )
        for nid, dn in (("na", "Ada Synthetic"), ("nb", "Bob Synthetic")):
            await conn.execute(
                text(
                    "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
                    f"created_by, updated_by) VALUES (:ws, :{nid}, :nt, '{dn}', :u, :u, :u)"
                ),
                p,
            )
        await conn.execute(
            text(
                "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
                "inverse_label, created_by, updated_by) "
                "VALUES (:ws, :rt, 'reports_to', 'Reports to', 'reports to', 'manages', :u, :u)"
            ),
            p,
        )
        await conn.execute(
            text(
                "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, "
                "target_id, asserted_by, created_by, updated_by) "
                "VALUES (:ws, :rel, :rt, :na, :nb, :u, :u, :u)"
            ),
            p,
        )
        await conn.execute(
            text(
                "INSERT INTO association_participant_def (workspace_id, id, node_type_id, "
                "role_key, label, relationship_type_id, created_by, updated_by) "
                "VALUES (:ws, :apd, :nt, 'assignee', 'Assignee', :rt, :u, :u)"
            ),
            p,
        )
    return Seed(user, ws, nt, na, nb, rt, rel, apd)


_INSERTS = {
    "relationship_type": (
        "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
        "inverse_label, created_by, updated_by) "
        "VALUES (:ws, gen_random_uuid(), 'x', 'X', 'x', 'y', :u, :u)"
    ),
    "relationship": (
        "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, target_id, "
        "asserted_by, created_by, updated_by) "
        "VALUES (:ws, gen_random_uuid(), :rt, :na, :nb, :u, :u, :u)"
    ),
    "association_participant_def": (
        "INSERT INTO association_participant_def (workspace_id, id, node_type_id, role_key, "
        "label, relationship_type_id, created_by, updated_by) "
        "VALUES (:ws, gen_random_uuid(), :nt, 'other', 'Other', :rt, :u, :u)"
    ),
}


def _params(seed: Seed, user: uuid.UUID | None = None) -> dict[str, uuid.UUID]:
    return {
        "ws": seed.ws,
        "u": user or seed.user,
        "rt": seed.relationship_type,
        "nt": seed.node_type,
        "na": seed.node_a,
        "nb": seed.node_b,
    }


@pytest.mark.parametrize("table", TABLES)
async def test_table_invisible_to_non_member_context(owner_db: OwnerDB, table: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    async with forged_context(seed.ws, outsider) as s:
        assert (await s.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one() == 0
    with pytest.raises(DBAPIError, match="row-level security"):
        async with forged_context(seed.ws, outsider) as s:
            await s.execute(text(_INSERTS[table]), _params(seed, outsider))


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


@pytest.mark.parametrize("table", TABLES)
async def test_non_member_forged_update_affects_no_rows(owner_db: OwnerDB, table: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    async with forged_context(seed.ws, outsider) as s:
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


@pytest.mark.parametrize("table", TABLES)
async def test_app_role_cannot_delete(owner_db: OwnerDB, table: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(DBAPIError, match="permission denied"):
        async with workspace_session(seed.ws, seed.user) as s:
            await s.execute(text(f"DELETE FROM {table}"))


async def test_composite_fk_rejects_cross_workspace_endpoint(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    params = _params(a) | {"na": b.node_a}
    with pytest.raises(IntegrityError, match="foreign key"):
        async with owner_db.connect(a.ws, a.user) as conn:
            await conn.execute(text(_INSERTS["relationship"]), params)


async def test_composite_fk_rejects_cross_workspace_type(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    params = _params(a) | {"rt": b.relationship_type}
    with pytest.raises(IntegrityError, match="foreign key"):
        async with owner_db.connect(a.ws, a.user) as conn:
            await conn.execute(text(_INSERTS["relationship"]), params)


_BAD_CLAIMS = {
    "assessment": "claim_type = 'assessment'",
    "pending": "lifecycle = 'pending'",
    "superseded_without_successor": "lifecycle = 'superseded'",
    "active_with_successor": "superseded_by_id = id",
    "archived_without_timestamp": "lifecycle = 'archived'",
    "timestamp_without_archived": "archived_at = now()",
}


@pytest.mark.parametrize("case", list(_BAD_CLAIMS))
async def test_relationship_claim_checks_reject_bad_rows(owner_db: OwnerDB, case: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    override = _BAD_CLAIMS[case]
    if case == "active_with_successor":
        override = f"superseded_by_id = '{seed.relationship}'"
    col, _, val = override.partition(" = ")
    sql = (
        "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, target_id, "
        f"asserted_by, created_by, updated_by, {col}) "
        f"VALUES (:ws, gen_random_uuid(), :rt, :na, :nb, :u, :u, :u, {val})"
    )
    with pytest.raises(IntegrityError, match="check constraint"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(text(sql), _params(seed))


@pytest.mark.parametrize("column", ["target_id", "source_id", "relationship_type_id"])
async def test_relationship_endpoints_immutable(owner_db: OwnerDB, column: str) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    new_value = {
        "target_id": seed.node_a,
        "source_id": seed.node_b,
        "relationship_type_id": uuid.uuid4(),
    }[column]
    with pytest.raises(DBAPIError, match="immutable"):
        async with workspace_session(seed.ws, seed.user) as s:
            await s.execute(text(f"UPDATE relationship SET {column} = :v"), {"v": new_value})


async def test_relationship_other_columns_remain_updatable(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    async with workspace_session(seed.ws, seed.user) as s:
        rows = await s.execute(
            text("UPDATE relationship SET verification = 'verified' RETURNING id")
        )
        assert len(rows.all()) == 1


# is_symmetric is immutable after creation (0007 trigger), so the symmetric CHECKs are
# exercised on INSERT.
_RT_INSERT = (
    "INSERT INTO relationship_type (workspace_id, id, key, label, forward_label, "
    "inverse_label, is_symmetric, source_types, target_types, created_by, updated_by) "
    "VALUES (:ws, gen_random_uuid(), 'peer', 'Peer', {fwd}, {inv}, true, {src}, {tgt}, :u, :u)"
)


@pytest.mark.parametrize(
    "values",
    [
        {"fwd": "'a'", "inv": "'b'", "src": "NULL", "tgt": "NULL"},
        {"fwd": "'a'", "inv": "'a'", "src": "ARRAY[gen_random_uuid()]::uuid[]", "tgt": "NULL"},
    ],
)
async def test_symmetric_type_checks(owner_db: OwnerDB, values: dict[str, str]) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="check constraint"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(text(_RT_INSERT.format(**values)), _params(seed))


async def test_symmetric_type_with_equal_sets_is_accepted(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    async with owner_db.connect(seed.ws, seed.user) as conn:
        await conn.execute(
            text(
                _RT_INSERT.format(
                    fwd="'works with'",
                    inv="'works with'",
                    src="ARRAY[:nt]::uuid[]",
                    tgt="ARRAY[:nt]::uuid[]",
                )
            ),
            {**_params(seed), "nt": seed.node_type},
        )


async def test_relationship_type_symmetry_cannot_be_toggled(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    with pytest.raises(IntegrityError, match="immutable"):
        async with owner_db.connect(seed.ws, seed.user) as conn:
            await conn.execute(
                text(
                    "UPDATE relationship_type SET is_symmetric = true, "
                    "forward_label = 'x', inverse_label = 'x'"
                )
            )


# --- octopus_delete_node (0011): the only hard-delete path for graph instance rows ----------


async def _graph_counts(owner_db: OwnerDB, seed: Seed) -> tuple[int, int]:
    [row] = await owner_db.fetch(
        "SELECT (SELECT count(*) FROM node) AS nodes, (SELECT count(*) FROM relationship) AS rels",
        None,
        seed.ws,
        seed.user,
    )
    return int(row["nodes"]), int(row["rels"])


async def test_delete_function_rejects_non_member_context(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    before = await _graph_counts(owner_db, seed)
    with pytest.raises(DBAPIError, match="not a member"):
        async with forged_context(seed.ws, outsider) as s:
            await s.execute(text("SELECT octopus_delete_node(:n)"), {"n": seed.node_a})
    assert await _graph_counts(owner_db, seed) == before == (2, 1)


async def _add_member(owner_db: OwnerDB, seed: Seed, email: str, role: str) -> uuid.UUID:
    user = await owner_db.insert_user(email)
    async with owner_db.connect(seed.ws, seed.user) as conn:
        await conn.execute(
            text(
                "INSERT INTO membership (workspace_id, user_id, role, added_by) "
                "VALUES (:ws, :u, :r, :by)"
            ),
            {"ws": seed.ws, "u": user, "r": role, "by": seed.user},
        )
    return user


async def test_delete_function_rejects_viewer_member(owner_db: OwnerDB) -> None:
    """Defence in depth (0013): a viewer's own app-role session cannot hard-delete directly."""
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    viewer = await _add_member(owner_db, seed, "viewer@synthetic.test", "viewer")
    before = await _graph_counts(owner_db, seed)
    with pytest.raises(DBAPIError, match="editor role required") as raised:
        async with workspace_session(seed.ws, viewer) as s:
            await s.execute(text("SELECT octopus_delete_node(:n)"), {"n": seed.node_a})
    assert getattr(raised.value.orig, "sqlstate", None) == "42501"  # insufficient_privilege
    assert await _graph_counts(owner_db, seed) == before == (2, 1)


async def test_delete_function_allows_editor_member(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    editor = await _add_member(owner_db, seed, "editor@synthetic.test", "editor")
    async with workspace_session(seed.ws, editor) as s:
        deleted = (
            await s.execute(text("SELECT octopus_delete_node(:n)"), {"n": seed.node_a})
        ).scalar_one()
    assert deleted == [seed.relationship]
    assert await _graph_counts(owner_db, seed) == (1, 0)


async def test_delete_function_ignores_foreign_node(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    async with workspace_session(a.ws, a.user) as s:
        deleted = (
            await s.execute(text("SELECT octopus_delete_node(:n)"), {"n": b.node_a})
        ).scalar_one()
    assert deleted == []
    assert await _graph_counts(owner_db, a) == (2, 1)
    assert await _graph_counts(owner_db, b) == (2, 1)


async def test_delete_function_deletes_node_and_incident_relationships(owner_db: OwnerDB) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    async with workspace_session(seed.ws, seed.user) as s:
        deleted = (
            await s.execute(text("SELECT octopus_delete_node(:n)"), {"n": seed.node_b})
        ).scalar_one()
    assert deleted == [seed.relationship]
    assert await _graph_counts(owner_db, seed) == (1, 0)


# --- octopus_delete_relationship (0016): the only hard-delete path for one relationship ------


async def test_delete_relationship_function_rejects_viewer_and_non_member(
    owner_db: OwnerDB,
) -> None:
    seed = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    viewer = await _add_member(owner_db, seed, "viewer@synthetic.test", "viewer")
    outsider = await owner_db.insert_user("mallory@synthetic.test")
    sql = text("SELECT octopus_delete_relationship(:r)")
    with pytest.raises(DBAPIError, match="editor role required") as raised:
        async with workspace_session(seed.ws, viewer) as s:
            await s.execute(sql, {"r": seed.relationship})
    assert getattr(raised.value.orig, "sqlstate", None) == "42501"  # insufficient_privilege
    with pytest.raises(DBAPIError, match="not a member") as raised:
        async with forged_context(seed.ws, outsider) as s:
            await s.execute(sql, {"r": seed.relationship})
    assert getattr(raised.value.orig, "sqlstate", None) == "42501"
    assert await _graph_counts(owner_db, seed) == (2, 1)
    editor = await _add_member(owner_db, seed, "editor@synthetic.test", "editor")
    async with workspace_session(seed.ws, editor) as s:
        assert (await s.execute(sql, {"r": seed.relationship})).scalar_one() is True
    assert await _graph_counts(owner_db, seed) == (2, 0)


async def test_delete_relationship_function_ignores_foreign_id(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    async with workspace_session(a.ws, a.user) as s:
        deleted = (
            await s.execute(text("SELECT octopus_delete_relationship(:r)"), {"r": b.relationship})
        ).scalar_one()
    assert deleted is False
    assert await _graph_counts(owner_db, a) == (2, 1)
    assert await _graph_counts(owner_db, b) == (2, 1)


async def test_delete_relationship_function_is_not_executable_by_public(
    owner_db: OwnerDB,
) -> None:
    rows = await owner_db.fetch(
        "SELECT p.prosecdef AS definer, p.proconfig AS config, "
        "has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec, "
        "has_function_privilege('octopus_app', p.oid, 'EXECUTE') AS app_exec "
        "FROM pg_proc p WHERE p.proname = 'octopus_delete_relationship'"
    )
    assert rows == [
        {
            "definer": True,
            "config": ["search_path=pg_catalog, pg_temp"],
            "public_exec": False,
            "app_exec": True,
        }
    ]


async def test_context_fk_rejects_cross_workspace_node(owner_db: OwnerDB) -> None:
    a = await _seed(owner_db, "Synthetic A", "alice@synthetic.test")
    b = await _seed(owner_db, "Synthetic B", "bob@synthetic.test")
    with pytest.raises(IntegrityError, match="foreign key"):
        async with owner_db.connect(a.ws, a.user) as conn:
            await conn.execute(
                text("UPDATE relationship SET context_node_id = :n WHERE id = :r"),
                {"n": b.node_a, "r": a.relationship},
            )
    c = uuid.uuid4()
    async with owner_db.connect(a.ws, a.user) as conn:  # an own node is accepted
        await conn.execute(
            text(
                "INSERT INTO node (workspace_id, id, node_type_id, display_name, asserted_by, "
                "created_by, updated_by) VALUES (:ws, :c, :nt, 'Context Synthetic', :u, :u, :u)"
            ),
            {"ws": a.ws, "c": c, "nt": a.node_type, "u": a.user},
        )
        await conn.execute(
            text("UPDATE relationship SET context_node_id = :n WHERE id = :r"),
            {"n": c, "r": a.relationship},
        )
    # No ON DELETE action: a context node cannot vanish under a relationship.
    with pytest.raises(IntegrityError, match="relationship_context_node_fk"):
        async with owner_db.connect(a.ws, a.user) as conn:
            await conn.execute(text("DELETE FROM node WHERE id = :n"), {"n": c})
