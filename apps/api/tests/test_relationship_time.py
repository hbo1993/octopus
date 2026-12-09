"""Business validity on relationships, end relationship and as-of (G07, G02 "end")."""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import event, text

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_workspaces import create_ws

MAR_JUN = {
    "from": {"date": "2026-03-01", "precision": "month"},
    "to": {"date": "2026-06-01", "precision": "month"},
}
UNKNOWN_OPEN = {"from": {"status": "unknown"}, "to": {"status": "open"}}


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


async def _create(env: Env, rt: str, src: str, tgt: str, validity: Any = None) -> Any:
    body: dict[str, Any] = {"relationship_type_key": rt, "source_id": src, "target_id": tgt}
    if validity is not None:
        body["validity"] = validity
    return await env.client.post(f"{env.root}/relationships", json=body, headers=env.editor.headers)


async def _end(env: Env, rel: dict[str, Any], valid_to: Any, *, version: int | None = None,
               who: str = "editor") -> Any:  # fmt: skip
    user = getattr(env, who)
    v = rel["version"] if version is None else version
    return await env.client.post(
        f"{env.root}/relationships/{rel['id']}/end",
        json={"valid_to": valid_to},
        headers={**user.headers, "If-Match": f'"{v}"'},
    )


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[list[str]]:
    rows = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = :c ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )
    return [list(r["field_keys"]) for r in rows]


async def test_create_with_validity_round_trips(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type("Leads", forward_label="leads", inverse_label="led by")
    r = await _create(env, rt["key"], a["id"], b["id"], MAR_JUN)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["validity"] == MAR_JUN and out["ended"] is True  # June 2026 is past
    got = await env.client.get(f"{env.root}/relationships/{out['id']}", headers=env.viewer.cookies)
    assert got.json()["validity"] == MAR_JUN
    assert "validity" in (await _audit(owner_db, env, "graph.create_relationship"))[0]
    other = await env.rel_type("Mentors", forward_label="mentors", inverse_label="mentored by")
    r = await _create(env, other["key"], a["id"], b["id"])
    assert r.status_code == 201, r.text
    assert r.json()["validity"] == UNKNOWN_OPEN and r.json()["ended"] is False
    rels = await env.node_rels(a["id"])
    assert {x["relationship_type"]["key"]: x["validity"] for x in rels} == {
        "leads": MAR_JUN,
        "mentors": UNKNOWN_OPEN,
    }
    assert all("as_of_certainty" not in x for x in rels)
    # Invalid validity is rejected on the body with codes, never values.
    bad = {"from": {"date": "2026-03-15", "precision": "month"}, "to": {"status": "open"}}
    third = await env.rel_type("Advises", forward_label="advises", inverse_label="advised by")
    r = await _create(env, third["key"], a["id"], b["id"], bad)
    assert r.status_code == 422
    err = r.json()["errors"][0]
    assert err["code"] == "invalid_date" and err["loc"][:3] == ["body", "validity", "from"]
    order = {
        "from": {"date": "2026-05-01", "precision": "month"},
        "to": {"date": "2026-04-01", "precision": "month"},
    }
    r = await _create(env, third["key"], a["id"], b["id"], order)
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "range_order"
    assert r.json()["errors"][0]["loc"][:3] == ["body", "validity", "to"]


async def test_end_relationship_rules(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo FDE A"), await env.node(person["key"], "Demo PM")
    rt = await env.rel_type()
    rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    r = await _end(env, rel, {"date": "2026-06-30", "precision": "day"})
    assert r.status_code == 200, r.text
    ended = r.json()
    assert ended["lifecycle"] == "active" and ended["ended"] is True
    assert ended["version"] == rel["version"] + 1
    assert ended["validity"] == {
        "from": {"status": "unknown"},
        "to": {"date": "2026-06-30", "precision": "day"},
    }
    assert await _audit(owner_db, env, "graph.end_relationship") == [["valid_to"]]
    r = await _end(env, ended, {"date": "2026-07-31", "precision": "day"})
    assert r.status_code == 422 and r.json()["code"] == "relationship_already_ended"
    # Ending before the start is range_order against the stored start.
    mentors = await env.rel_type("Mentors", forward_label="mentors", inverse_label="mentored by")
    fresh = (
        await _create(
            env, mentors["key"], a["id"], b["id"],
            {"from": {"date": "2026-05-01", "precision": "month"}, "to": {"status": "open"}},
        )
    ).json()  # fmt: skip
    r = await _end(env, fresh, {"date": "2026-04-01", "precision": "month"})
    assert r.status_code == 422 and r.json()["code"] == "range_order"
    assert r.json()["errors"][0]["loc"] == ["body", "valid_to"]
    # Ending inside the start month is accepted (a coarse start compares by its first day).
    r = await _end(env, fresh, {"date": "2026-05-20", "precision": "day"})
    assert r.status_code == 200, r.text
    # Archived relationships cannot be ended.
    advises = await env.rel_type("Advises", forward_label="advises", inverse_label="advised by")
    other = (await _create(env, advises["key"], a["id"], b["id"])).json()
    archived = (await env.act(other, "archive")).json()
    r = await _end(env, archived, {"date": "2026-06-30", "precision": "day"})
    assert r.status_code == 422 and r.json()["code"] == "relationship_archived"
    # A stale If-Match is a version conflict.
    peer = await env.rel_type("Peer", forward_label="peer", inverse_label="peer", is_symmetric=True)
    p = (await _create(env, peer["key"], a["id"], b["id"])).json()
    r = await _end(env, p, {"date": "2026-06-30", "precision": "day"}, version=p["version"] + 5)
    assert r.status_code == 409 and r.json()["type"] == "version_conflict"
    # valid_to must be a dated bound: no unknown/open, no malformed date.
    for bad in (
        {"status": "unknown"},
        {"status": "open"},
        {"date": "2026-06-15", "precision": "month"},
    ):
        r = await _end(env, p, bad)
        assert r.status_code == 422, bad
        assert r.json()["errors"][0]["loc"][:2] == ["body", "valid_to"]


async def test_as_of_filters_and_marks_certainty(env: Env) -> None:
    person, uc = await env.node_type("Person"), await env.node_type("Use Case")
    pm, fde = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    sme = await env.node(person["key"], "Demo SME")
    case = await env.node(uc["key"], "Education AI Use Case")
    leads = await env.rel_type("Leads", forward_label="leads", inverse_label="led by")
    assert (await _create(env, leads["key"], pm["id"], case["id"], MAR_JUN)).status_code == 201
    later = {"from": {"date": "2026-07-01", "precision": "day"}, "to": {"status": "open"}}
    assert (await _create(env, leads["key"], fde["id"], case["id"], later)).status_code == 201
    assert (await _create(env, leads["key"], sme["id"], case["id"])).status_code == 201

    def rows(items: list[dict[str, Any]]) -> dict[str, str]:
        return {x["other"]["display_name"]: x["as_of_certainty"] for x in items}

    april = await env.node_rels(case["id"], as_of="2026-04-15")
    assert rows(april) == {"Demo PM": "definite", "Demo SME": "possible"}
    august = await env.node_rels(case["id"], as_of="2026-08-01")
    assert rows(august) == {"Demo FDE A": "definite", "Demo SME": "possible"}
    edge = await env.node_rels(case["id"], as_of="2026-03-10")
    assert rows(edge) == {"Demo PM": "possible", "Demo SME": "possible"}
    assert len(await env.node_rels(case["id"])) == 3
    r = await env.client.get(
        f"{env.root}/nodes/{case['id']}/relationships",
        params={"as_of": "2026-13-01"},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 422


async def test_ended_relationship_visible_as_of_past_but_hidden_in_graph(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo FDE A"), await env.node(person["key"], "Demo PM")
    c = await env.node(person["key"], "Demo SME")
    rt = await env.rel_type()
    rel = (
        await _create(
            env, rt["key"], a["id"], b["id"],
            {"from": {"date": "2020-01-01", "precision": "year"}, "to": {"status": "open"}},
        )
    ).json()  # fmt: skip
    live = (await _create(env, rt["key"], a["id"], c["id"])).json()
    future = {"from": {"status": "unknown"}, "to": {"date": "2999-01-01", "precision": "year"}}
    later = await env.rel_type("Mentors", forward_label="mentors", inverse_label="mentored by")
    planned = (await _create(env, later["key"], a["id"], c["id"], future)).json()
    assert planned["ended"] is False
    ended = (await _end(env, rel, {"date": "2021-06-30", "precision": "day"})).json()
    assert ended["ended"] is True
    listed = await env.node_rels(a["id"])
    assert {x["id"]: x["ended"] for x in listed} == {
        rel["id"]: True,
        live["id"]: False,
        planned["id"]: False,
    }
    past = await env.node_rels(a["id"], as_of="2021-03-01")
    assert {x["id"] for x in past} == {rel["id"], live["id"], planned["id"]}
    # From 2020 (year) to 30 Jun 2021 (day): 1 Mar 2021 is past the start year, so definite.
    assert {x["id"]: x["as_of_certainty"] for x in past}[rel["id"]] == "definite"
    assert {x["id"] for x in await env.node_rels(a["id"], as_of="2021-07-01")} == {
        live["id"],
        planned["id"],
    }
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood", params={"focus": a["id"]}, headers=env.viewer.cookies
    )
    assert r.status_code == 200, r.text
    edge_ids = {e["id"] for e in r.json()["edges"]}
    assert rel["id"] not in edge_ids and {live["id"], planned["id"]} <= edge_ids
    assert b["id"] not in {n["id"] for n in r.json()["nodes"]}  # reached only through it
    r = await env.client.get(
        f"{env.root}/graph/edges",
        params={"ids": ",".join([a["id"], b["id"], c["id"]])},
        headers=env.viewer.cookies,
    )
    assert {e["id"] for e in r.json()["edges"]} == {live["id"], planned["id"]}


async def test_as_of_with_include_archived_rejected(env: Env) -> None:
    person = await env.node_type("Person")
    a = await env.node(person["key"], "Demo PM")
    r = await env.client.get(
        f"{env.root}/nodes/{a['id']}/relationships",
        params={"as_of": "2026-04-15", "include_archived": "true"},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 422
    body = r.json()
    assert body["code"] == "as_of_excludes_archived"
    assert body["errors"][0]["loc"] == ["query", "as_of"]


async def test_end_foreign_relationship_404(client: AsyncClient, env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type()
    rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    outsider = await create_test_session("outsider@synthetic.test")
    other_ws = await create_ws(client, outsider)
    body = {"valid_to": {"date": "2026-06-30", "precision": "day"}}
    headers = {**outsider.headers, "If-Match": '"1"'}
    foreign = await client.post(
        f"/api/v1/workspaces/{other_ws}/relationships/{rel['id']}/end", json=body, headers=headers
    )
    missing = await client.post(
        f"/api/v1/workspaces/{other_ws}/relationships/{uuid.uuid4()}/end",
        json=body,
        headers=headers,
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()
    # The outsider cannot reach the owning workspace either.
    r = await client.post(f"{env.root}/relationships/{rel['id']}/end", json=body, headers=headers)
    assert r.status_code == 404


async def test_viewer_cannot_end(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type()
    rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    r = await _end(env, rel, {"date": "2026-06-30", "precision": "day"}, who="viewer")
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    assert got.json()["version"] == 1 and got.json()["ended"] is False


@pytest.mark.parametrize("who", ["editor", "admin"])
async def test_editor_and_admin_can_end(env: Env, who: str) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type()
    rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    r = await _end(env, rel, {"date": "2026-06-30", "precision": "day"}, who=who)
    assert r.status_code == 200, r.text


async def test_concurrent_double_end_exactly_one_wins(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type()
    rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    results = await asyncio.gather(
        _end(env, rel, {"date": "2026-06-30", "precision": "day"}),
        _end(env, rel, {"date": "2026-07-31", "precision": "day"}, who="admin"),
    )
    codes = sorted(r.status_code for r in results)
    # The loser blocks on the row's FOR UPDATE, then sees version 2 against its If-Match of 1.
    assert codes == [200, 409], [r.text for r in results]
    loser = next(r for r in results if r.status_code != 200)
    assert loser.json()["type"] == "version_conflict", loser.text
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    assert got.json()["version"] == rel["version"] + 1


async def test_end_from_unknown_end_is_allowed(env: Env) -> None:
    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    rt = await env.rel_type()
    unknown_end = {"from": {"status": "unknown"}, "to": {"status": "unknown"}}
    rel = (await _create(env, rt["key"], a["id"], b["id"], unknown_end)).json()
    assert rel["validity"] == unknown_end
    r = await _end(env, rel, {"date": "2026-06-01", "precision": "month"})
    assert r.status_code == 200, r.text
    assert r.json()["validity"]["to"] == {"date": "2026-06-01", "precision": "month"}


async def test_as_of_with_foreign_node_404(client: AsyncClient, env: Env) -> None:
    person = await env.node_type("Person")
    a = await env.node(person["key"], "Demo PM")
    outsider = await create_test_session("outsider@synthetic.test")
    other_ws = await create_ws(client, outsider)
    foreign = await client.get(
        f"/api/v1/workspaces/{other_ws}/nodes/{a['id']}/relationships",
        params={"as_of": "2026-04-15"},
        headers=outsider.cookies,
    )
    missing = await client.get(
        f"/api/v1/workspaces/{other_ws}/nodes/{uuid.uuid4()}/relationships",
        params={"as_of": "2026-04-15"},
        headers=outsider.cookies,
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()


async def test_ended_follows_the_utc_date_whatever_the_session_timezone(env: Env) -> None:
    """A far-east connection default (UTC+14) must not move "today": workspace_session pins UTC."""
    from octopus.platform.db import app_engine

    person = await env.node_type("Person")
    a, b = await env.node(person["key"], "Demo PM"), await env.node(person["key"], "Demo FDE A")
    c = await env.node(person["key"], "Demo SME")
    rt = await env.rel_type()
    from octopus.platform.db import workspace_session

    async with workspace_session(uuid.UUID(env.ws), env.admin.user_id) as session:
        # The database's own UTC day, read in one session: no midnight flake.
        zone = (await session.execute(text("SELECT current_setting('TimeZone')"))).scalar_one()
        assert zone == "UTC"
        utc_today = (await session.execute(text("SELECT current_date"))).scalar_one().isoformat()
    today_rel = (await _create(env, rt["key"], a["id"], b["id"])).json()
    today_rel = (await _end(env, today_rel, {"date": utc_today, "precision": "day"})).json()
    yesterday = (await _create(env, rt["key"], a["id"], c["id"])).json()
    past = {"date": "2020-01-01", "precision": "day"}
    yesterday = (await _end(env, yesterday, past)).json()

    engine = app_engine()

    def far_east(dbapi_connection: Any, _record: Any) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("SET TIME ZONE 'Pacific/Kiritimati'")
        cursor.close()

    await engine.dispose()
    event.listen(engine.sync_engine, "connect", far_east)
    try:
        async with engine.connect() as raw:  # the connection default really is UTC+14
            zone = (await raw.execute(text("SHOW TIME ZONE"))).scalar_one()
            assert zone == "Pacific/Kiritimati"
        got = await env.client.get(
            f"{env.root}/relationships/{today_rel['id']}", headers=env.viewer.cookies
        )
        assert got.json()["ended"] is False  # the end day itself is still valid (inclusive)
        listed = {x["id"]: x["ended"] for x in await env.node_rels(a["id"])}
        assert listed == {today_rel["id"]: False, yesterday["id"]: True}
        r = await env.client.get(
            f"{env.root}/graph/edges",
            params={"ids": ",".join([a["id"], b["id"], c["id"]])},
            headers=env.viewer.cookies,
        )
        assert {e["id"] for e in r.json()["edges"]} == {today_rel["id"]}
        from octopus.platform.db import workspace_session

        async with workspace_session(uuid.UUID(env.ws), env.admin.user_id) as s:
            row = (await s.execute(text("SELECT current_setting('TimeZone'), current_date"))).one()
        assert row[0] == "UTC" and row[1].isoformat() == utc_today
    finally:
        event.remove(engine.sync_engine, "connect", far_east)
        await engine.dispose()
