"""CP3 final-review hardening: graph edges read, shared-layer bounds, integrity backstops and
negative authorization/isolation cases (direct dispatch and foreign IDs)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from octopus.modules.commands.bus import Command, Handler, WorkspaceContext, dispatch
from octopus.modules.graph import commands as graph_commands
from octopus.modules.graph import queries
from octopus.modules.graph.commands import (
    ArchiveRelationship,
    CreateRelationship,
    RestoreRelationship,
    handle_archive_relationship,
    handle_create_relationship,
    handle_restore_relationship,
)
from octopus.modules.ontology.commands import (
    ArchiveRelationshipType,
    CreateRelationshipType,
    RestoreRelationshipType,
    UpdateRelationshipType,
    handle_archive_relationship_type,
    handle_create_relationship_type,
    handle_restore_relationship_type,
    handle_update_relationship_type,
)
from octopus.platform.db import app_engine, workspace_session
from octopus.platform.errors import ForbiddenAction, ValidationFailed
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_relationships import Env
from tests.test_workspaces import create_ws


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    viewer = await create_test_session("viewer@synthetic.test")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


async def _foreign_ws(client: AsyncClient) -> tuple[SignedInUser, str, dict[str, Any]]:
    """A second workspace with one Person node and a relationship type ``knows``."""
    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    root = f"/api/v1/workspaces/{ws_b}"
    nt = await client.post(f"{root}/node-types", json={"label": "Person"}, headers=other.headers)
    a = await client.post(
        f"{root}/nodes",
        json={"node_type_key": nt.json()["key"], "display_name": "Foreign A"},
        headers=other.headers,
    )
    b = await client.post(
        f"{root}/nodes",
        json={"node_type_key": nt.json()["key"], "display_name": "Foreign B"},
        headers=other.headers,
    )
    rt = await client.post(
        f"{root}/relationship-types",
        json={"label": "Knows", "forward_label": "knows", "inverse_label": "known by"},
        headers=other.headers,
    )
    rel = await client.post(
        f"{root}/relationships",
        json={
            "relationship_type_key": rt.json()["key"],
            "source_id": a.json()["id"],
            "target_id": b.json()["id"],
        },
        headers=other.headers,
    )
    assert rel.status_code == 201, rel.text
    return other, ws_b, {"a": a.json(), "b": b.json(), "rt": rt.json(), "rel": rel.json()}


def _ctx(env: Env, user: SignedInUser) -> WorkspaceContext:
    return WorkspaceContext(
        workspace_id=uuid.UUID(env.ws), user_id=user.user_id, role=None, request_id="r"
    )


async def _edges(env: Env, ids: list[str], who: SignedInUser | None = None) -> Any:
    return await env.client.get(
        f"{env.root}/graph/edges",
        params={"ids": ",".join(ids)},
        headers=(who or env.viewer).cookies,
    )


# --- I1: GET /graph/edges -------------------------------------------------------------------


async def test_graph_edges_among_ids(env: Env) -> None:
    person = await env.node_type("Person")
    f, a, b, c = [(await env.node(person["key"], n))["id"] for n in ("F", "A", "B", "C")]
    rt = await env.rel_type("Knows")
    for s, t in ((f, a), (f, b), (a, c), (b, c)):
        assert (await env.create(rt["key"], s, t)).status_code == 201
    # The view after "focus F, expand A" holds F, A, B, C: the B-C link must be included.
    r = await _edges(env, [f, a, b, c])
    assert r.status_code == 200, r.text
    pairs = {(e["source_id"], e["target_id"]) for e in r.json()["edges"]}
    assert pairs == {(f, a), (f, b), (a, c), (b, c)}
    edge = r.json()["edges"][0]
    assert set(edge) == {
        "id",
        "type_key",
        "source_id",
        "target_id",
        "label",
        "inverse_label",
        "is_symmetric",
    }
    # Both endpoints must be listed.
    assert {(e["source_id"], e["target_id"]) for e in (await _edges(env, [b, c])).json()["edges"]}
    assert (await _edges(env, [c])).json()["edges"] == []
    # Unknown IDs simply match nothing.
    r = await _edges(env, [b, c, str(uuid.uuid4())])
    assert len(r.json()["edges"]) == 1


async def test_graph_edges_exclude_archived(env: Env) -> None:
    person = await env.node_type("Person")
    a, b, c = [(await env.node(person["key"], n)) for n in ("A", "B", "C")]
    rt = await env.rel_type("Knows")
    ab = (await env.create(rt["key"], a["id"], b["id"])).json()
    assert (await env.create(rt["key"], b["id"], c["id"])).status_code == 201
    ids = [a["id"], b["id"], c["id"]]
    assert len((await _edges(env, ids)).json()["edges"]) == 2
    assert (await env.act(ab, "archive")).status_code == 200
    assert len((await _edges(env, ids)).json()["edges"]) == 1
    r = await env.client.post(
        f"{env.root}/nodes/{c['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{c["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert (await _edges(env, ids)).json()["edges"] == []


async def test_graph_edges_workspace_isolation(client: AsyncClient, env: Env) -> None:
    other, ws_b, foreign = await _foreign_ws(client)
    person = await env.node_type("Person")
    a = (await env.node(person["key"], "A"))["id"]
    fids = [foreign["a"]["id"], foreign["b"]["id"]]
    # Foreign IDs through my workspace route match nothing (no 404, no oracle).
    r = await _edges(env, [a, *fids])
    assert r.status_code == 200 and r.json() == {"edges": []}
    # The foreign owner sees their own edge through their workspace.
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/edges",
        params={"ids": ",".join(fids)},
        headers=other.cookies,
    )
    assert r.status_code == 200 and len(r.json()["edges"]) == 1
    # A non-member of B gets the uniform 404.
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/graph/edges",
        params={"ids": ",".join(fids)},
        headers=env.admin.cookies,
    )
    assert r.status_code == 404


async def test_graph_edges_validation(env: Env) -> None:
    person = await env.node_type("Person")
    a = (await env.node(person["key"], "A"))["id"]
    r = await _edges(env, [str(uuid.uuid4()) for _ in range(301)])
    assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    r = await _edges(env, [a, "not-a-uuid"])
    assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    assert "not-a-uuid" not in r.text
    r = await env.client.get(f"{env.root}/graph/edges", headers=env.viewer.cookies)
    assert r.status_code == 422
    r = await env.client.get(
        f"{env.root}/graph/edges", params={"ids": ","}, headers=env.viewer.cookies
    )
    assert r.status_code == 422
    assert (await _edges(env, [str(uuid.uuid4()) for _ in range(300)])).status_code == 200


# --- S1: bounds in the shared query/command layer ---------------------------------------------


async def test_query_layer_enforces_bounds(env: Env) -> None:
    person = await env.node_type("Person")
    a = uuid.UUID((await env.node(person["key"], "A"))["id"])
    ctx = _ctx(env, env.viewer)
    for depth, limit in ((0, 10), (3, 10), (1, 0), (1, 301)):
        with pytest.raises(ValidationFailed):
            await queries.get_neighbourhood(ctx, a, depth=depth, type_keys=None, limit=limit)
    with pytest.raises(ValidationFailed):
        await queries.get_graph_edges(ctx, [uuid.uuid4() for _ in range(301)])
    with pytest.raises(ValidationFailed):
        await queries.get_graph_edges(ctx, [])
    # Duplicates collapse before the bound is checked.
    assert (await queries.get_graph_edges(ctx, [a] * 400)).edges == []


def test_create_relationship_command_validates_key() -> None:
    ok = {"source_id": uuid.uuid4(), "target_id": uuid.uuid4()}
    for bad in ("Bad Key", "x" * 64, "1abc", "a-b", ""):
        with pytest.raises(ValidationError):
            CreateRelationship(relationship_type_key=bad, **ok)
    assert CreateRelationship(relationship_type_key="reports_to", **ok)


async def test_create_relationship_http_rejects_malformed_key(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "A"), await env.node(person["key"], "B")
    r = await env.create("Not A Key", a["id"], b["id"])
    assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    assert "Not A Key" not in r.text


# --- S2/S3: timeouts and edge bounds ----------------------------------------------------------


async def test_node_relationships_sets_statement_timeout(env: Env) -> None:
    person = await env.node_type("Person")
    a = await env.node(person["key"], "A")
    seen: list[str] = []

    def spy(*args: Any) -> None:
        seen.append(str(args[2]))

    engine = app_engine().sync_engine
    event.listen(engine, "before_cursor_execute", spy)
    try:
        await env.node_rels(a["id"])
    finally:
        event.remove(engine, "before_cursor_execute", spy)
    timeout = next(i for i, s in enumerate(seen) if "statement_timeout" in s)
    rel_query = next(i for i, s in enumerate(seen) if "FROM relationship r" in s)
    assert timeout < rel_query


async def test_node_relationships_timeout_is_503(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    person = await env.node_type("Person")
    a = await env.node(person["key"], "A")
    monkeypatch.setattr(queries, "TIMEOUT_SQL", "SET LOCAL statement_timeout = '50ms'")
    original = queries.workspace_session

    def slow_session(ws: Any, uid: Any) -> Any:
        cm = original(ws, uid)

        class Wrapped:
            async def __aenter__(self) -> Any:
                s = await cm.__aenter__()
                real = s.execute

                async def execute(stmt: Any, *a: Any, **k: Any) -> Any:
                    if "FROM relationship r" in str(stmt):
                        stmt = text("SELECT pg_sleep(0.2)")
                    return await real(stmt, *a, **k)

                s.execute = execute  # pyright: ignore[reportAttributeAccessIssue]
                return s

            async def __aexit__(self, *exc: Any) -> Any:
                return await cm.__aexit__(*exc)

        return Wrapped()

    monkeypatch.setattr(queries, "workspace_session", slow_session)
    r = await env.client.get(f"{env.root}/nodes/{a['id']}/relationships", headers=env.admin.cookies)
    assert r.status_code == 503 and set(r.json()) == {"type", "title", "status"}


async def test_neighbourhood_and_edges_cap_edge_count(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    person = await env.node_type("Person")
    a, b, c = [(await env.node(person["key"], n))["id"] for n in ("A", "B", "C")]
    rt = await env.rel_type("Knows")
    for s, t in ((a, b), (a, c), (b, c)):
        assert (await env.create(rt["key"], s, t)).status_code == 201
    monkeypatch.setattr(queries, "MAX_EDGES", 2)
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood", params={"focus": a}, headers=env.viewer.cookies
    )
    assert r.status_code == 200 and len(r.json()["edges"]) == 2
    assert len((await _edges(env, [a, b, c])).json()["edges"]) == 2


# --- S4: migration 0007 integrity backstops ---------------------------------------------------


async def test_unique_violation_maps_to_duplicate_relationship(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "A"), await env.node(person["key"], "B")
    rt = await env.rel_type()
    first = (await env.create(rt["key"], a["id"], b["id"])).json()
    calls = 0
    original = graph_commands._active_duplicate  # pyright: ignore[reportPrivateUsage]

    async def skip_first_check(*args: Any, **kwargs: Any) -> list[uuid.UUID]:
        nonlocal calls
        calls += 1
        return [] if calls % 2 == 1 else await original(*args, **kwargs)

    # The pre-check is bypassed, so only the partial unique index can catch the duplicate.
    monkeypatch.setattr(graph_commands, "_active_duplicate", skip_first_check)
    r = await env.create(rt["key"], a["id"], b["id"])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [first["id"]]
    # Restore path: archive the first, create a second, then restore the first.
    monkeypatch.setattr(graph_commands, "_active_duplicate", original)
    archived = (await env.act(first, "archive")).json()
    second = (await env.create(rt["key"], a["id"], b["id"])).json()
    calls = 0
    monkeypatch.setattr(graph_commands, "_active_duplicate", skip_first_check)
    r = await env.act(archived, "restore")
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [second["id"]]


async def test_partial_unique_index_rejects_second_active(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "A"), await env.node(person["key"], "B")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    ws = uuid.UUID(env.ws)
    sql = (
        "INSERT INTO relationship (workspace_id, relationship_type_id, source_id, target_id, "
        "asserted_by, created_by, updated_by, lifecycle, archived_at) "
        "VALUES (:ws, :rt, :s, :t, :u, :u, :u, CAST(:lc AS claim_lifecycle), "
        "CASE WHEN :lc = 'archived' THEN now() END)"
    )
    p = {"ws": ws, "rt": rt["id"], "s": a["id"], "t": b["id"], "u": env.admin.user_id}
    with pytest.raises(IntegrityError, match="relationship_active_unique_idx"):
        async with owner_db.connect(ws, env.admin.user_id) as conn:
            await conn.execute(text(sql), {**p, "lc": "active"})
    async with owner_db.connect(ws, env.admin.user_id) as conn:  # archived rows do not count
        await conn.execute(text(sql), {**p, "lc": "archived"})
    with pytest.raises(IntegrityError, match="relationship_not_self_superseded"):
        async with owner_db.connect(ws, env.admin.user_id) as conn:
            await conn.execute(
                text(
                    "UPDATE relationship SET lifecycle = 'superseded', superseded_by_id = id "
                    "WHERE id = :id"
                ),
                {"id": rel["id"]},
            )


@pytest.mark.parametrize("column", ["key", "is_symmetric"])
async def test_relationship_type_key_and_symmetry_immutable(env: Env, column: str) -> None:
    rt = await env.rel_type()
    value: Any = "renamed" if column == "key" else True
    with pytest.raises(DBAPIError, match="immutable"):
        async with workspace_session(uuid.UUID(env.ws), env.admin.user_id) as s:
            await s.execute(
                text(f"UPDATE relationship_type SET {column} = :v WHERE id = :id"),
                {"v": value, "id": rt["id"]},
            )
    async with workspace_session(uuid.UUID(env.ws), env.admin.user_id) as s:  # others still may
        await s.execute(
            text("UPDATE relationship_type SET label = 'Renamed' WHERE id = :id"),
            {"id": rt["id"]},
        )


# --- S8: negative authorization and isolation -------------------------------------------------


async def test_foreign_relationship_id_is_identical_404(client: AsyncClient, env: Env) -> None:
    _, _, foreign = await _foreign_ws(client)
    fid = foreign["rel"]["id"]
    missing = str(uuid.uuid4())
    h = {**env.editor.headers, "If-Match": '"1"'}
    results: list[str] = []
    for rid in (fid, missing):
        for method, path in (
            ("GET", f"/relationships/{rid}"),
            ("POST", f"/relationships/{rid}/archive"),
            ("POST", f"/relationships/{rid}/restore"),
        ):
            r = await client.request(method, f"{env.root}{path}", headers=h)
            assert r.status_code == 404
            results.append(r.text)
    assert len(set(results)) == 1


async def test_neighbourhood_type_filter_with_foreign_key_is_unknown(
    client: AsyncClient, env: Env
) -> None:
    _, _, foreign = await _foreign_ws(client)
    person = await env.node_type("Person")
    a = await env.node(person["key"], "A")
    assert foreign["rt"]["key"] == "knows"
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood",
        params={"focus": a["id"], "types": foreign["rt"]["key"]},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 422 and r.json()["code"] == "unknown_relationship_type"


async def _forbidden(ctx: WorkspaceContext, cmd: Command, handler: Handler[Any]) -> None:
    with pytest.raises(ForbiddenAction):
        await dispatch(ctx, cmd, handler)


async def test_direct_dispatch_role_restrictions(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "A"), await env.node(person["key"], "B")
    rt = await env.rel_type()
    rel = (await env.create(rt["key"], a["id"], b["id"])).json()
    viewer, editor = _ctx(env, env.viewer), _ctx(env, env.editor)
    rid, rt_id = uuid.UUID(rel["id"]), uuid.UUID(rt["id"])
    await _forbidden(
        viewer,
        CreateRelationship(
            relationship_type_key=rt["key"],
            source_id=uuid.UUID(b["id"]),
            target_id=uuid.UUID(a["id"]),
        ),
        handle_create_relationship,
    )
    await _forbidden(
        viewer,
        ArchiveRelationship(relationship_id=rid, expected_version=1),
        handle_archive_relationship,
    )
    await _forbidden(
        viewer,
        RestoreRelationship(relationship_id=rid, expected_version=1),
        handle_restore_relationship,
    )
    for ctx in (viewer, editor):
        await _forbidden(
            ctx,
            CreateRelationshipType(label="X", forward_label="x", inverse_label="y"),
            handle_create_relationship_type,
        )
        await _forbidden(
            ctx,
            UpdateRelationshipType(relationship_type_id=rt_id, expected_version=1, label="Z"),
            handle_update_relationship_type,
        )
        await _forbidden(
            ctx,
            ArchiveRelationshipType(relationship_type_id=rt_id, expected_version=1),
            handle_archive_relationship_type,
        )
        await _forbidden(
            ctx,
            RestoreRelationshipType(relationship_type_id=rt_id, expected_version=1),
            handle_restore_relationship_type,
        )
    rows = await owner_db.fetch(
        "SELECT count(*) AS n FROM relationship WHERE workspace_id = :ws",
        {"ws": uuid.UUID(env.ws)},
        workspace_id=uuid.UUID(env.ws),
    )
    assert rows[0]["n"] == 1
    got = await env.client.get(f"{env.root}/relationships/{rid}", headers=env.viewer.cookies)
    assert got.json()["lifecycle"] == "active" and got.json()["version"] == 1
