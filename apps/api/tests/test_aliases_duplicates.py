"""M1.3 G11: aliases and the possible-duplicate warning (plan decisions 3 and 4)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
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


async def _create(env: Env, type_key: str, name: str, **extra: Any) -> Any:
    return await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": type_key, "display_name": name, **extra},
        headers=env.editor.headers,
    )


async def _get(env: Env, node_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/nodes/{node_id}", headers=env.viewer.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _patch(env: Env, node: dict[str, Any], body: dict[str, Any]) -> Any:
    return await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json=body,
        headers={**env.editor.headers, "If-Match": f'"{node["version"]}"'},
    )


async def _dups(env: Env, **params: Any) -> Any:
    return await env.client.get(
        f"{env.root}/nodes/possible-duplicates", params=params, headers=env.viewer.cookies
    )


async def _node_count(owner_db: OwnerDB, ws: str) -> int:
    rows = await owner_db.fetch("SELECT count(*) AS c FROM node", None, uuid.UUID(ws))
    return int(rows[0]["c"])


async def _alias_rows(owner_db: OwnerDB, ws: str) -> list[dict[str, Any]]:
    return await owner_db.fetch("SELECT node_id, alias FROM node_alias", None, uuid.UUID(ws))


def _errors(r: Any) -> list[tuple[list[Any], str]]:
    return [(e["loc"], e["code"]) for e in r.json().get("errors", [])]


async def test_entity_search_matches_aliases_once_and_keeps_workspace_scope(env: Env) -> None:
    person = await env.node_type("Person")
    created = await _create(env, person["key"], "Delivery Lead", aliases=["Demo PM", "Lead PM"])
    assert created.status_code == 201, created.text
    other_workspace = await create_ws(env.client, env.viewer, "Other workspace")
    cases = [("pm", [created.json()["id"]]), ("delivery", [created.json()["id"]]), ("%", [])]
    for query, expected in cases:
        hits = await env.client.get(
            f"{env.root}/nodes", params={"q": query}, headers=env.viewer.cookies
        )
        assert hits.status_code == 200, hits.text
        assert [node["id"] for node in hits.json()["items"]] == expected
    foreign = await env.client.get(
        f"/api/v1/workspaces/{other_workspace}/nodes",
        params={"q": "Demo PM"},
        headers=env.viewer.cookies,
    )
    assert foreign.status_code == 200, foreign.text
    assert foreign.json()["items"] == []


async def test_create_and_replace_aliases(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    r = await _create(env, person["key"], "Demo Person", aliases=["PM Demo", "D. PM"])
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["aliases"] == ["D. PM", "PM Demo"]  # lower(alias) order
    assert (await _get(env, created["id"]))["aliases"] == ["D. PM", "PM Demo"]

    r = await _patch(env, created, {"aliases": ["Demo P."]})
    assert r.status_code == 200, r.text
    replaced = r.json()
    assert replaced["aliases"] == ["Demo P."]
    assert replaced["version"] == created["version"] + 1

    r = await _patch(env, replaced, {"display_name": "Demo Person Renamed"})
    assert r.status_code == 200, r.text
    assert r.json()["aliases"] == ["Demo P."]  # omitted aliases = kept

    # Case and spacing only: the exact text changed, so it is saved (the user sees "Saved").
    kept = r.json()
    r = await _patch(env, kept, {"aliases": ["demo   p."]})
    assert r.status_code == 200, r.text
    recased = r.json()
    assert recased["aliases"] == ["demo   p."]
    assert recased["version"] == kept["version"] + 1
    assert (await _get(env, created["id"]))["aliases"] == ["demo   p."]

    # The exact same list again (outer whitespace is stripped on input): a no-op, no version
    # bump, no audit event.
    r = await _patch(env, recased, {"aliases": ["  demo   p.  "]})
    assert r.status_code == 200, r.text
    assert r.json()["version"] == recased["version"]

    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command IN ('graph.create_node', 'graph.update_node') "
        "ORDER BY occurred_at, id",
        None,
        uuid.UUID(env.ws),
    )
    assert [list(a["field_keys"]) for a in audit] == [
        ["display_name", "aliases"],
        ["aliases"],
        ["display_name"],
        ["aliases"],
    ]
    dump = repr(audit).lower()
    for text in ("d. pm", "pm demo", "demo p."):
        assert text not in dump


async def test_alias_validation(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    cases: list[tuple[str, list[str], list[Any], str]] = [
        ("demo  pm", ["Demo PM"], ["aliases", 0], "duplicate_alias"),
        ("Synthetic X", ["X Y", "x   y"], ["aliases", 1], "duplicate_alias"),
        ("Synthetic Y", [f"Alias {i}" for i in range(21)], ["body", "aliases"], "too_many_items"),
        # Request-model locations are echoed as strings by the error handler.
        ("Synthetic Z", ["a\u0007b"], ["body", "aliases", "0"], "invalid_characters"),
    ]
    for name, aliases, loc, code in cases:
        r = await _create(env, person["key"], name, aliases=aliases)
        assert r.status_code == 422, (name, r.text)
        assert (loc, code) in _errors(r), (name, r.json())
    assert await _node_count(owner_db, env.ws) == 0
    assert await _alias_rows(owner_db, env.ws) == []

    # On update too: nothing is written.
    node = (await _create(env, person["key"], "Demo PM", aliases=["Keep Me"])).json()
    r = await _patch(env, node, {"aliases": ["Other", " demo pm "]})
    assert r.status_code == 422, r.text
    assert (["aliases", 1], "duplicate_alias") in _errors(r)
    # Renaming onto an existing alias would leave alias == name: rejected on display_name.
    r = await _patch(env, node, {"display_name": "keep me"})
    assert r.status_code == 422, r.text
    assert (["display_name"], "duplicate_alias") in _errors(r)
    after = await _get(env, node["id"])
    assert after["aliases"] == ["Keep Me"]
    assert after["display_name"] == "Demo PM"
    assert after["version"] == node["version"]


async def test_aliases_is_a_reserved_property_key(env: Env) -> None:
    nt = await env.node_type("Person")
    r = await env.client.post(
        f"{env.root}/node-types/{nt['id']}/properties",
        json={"label": "Aliases", "datatype": "short_text", "key": "aliases"},
        headers=env.admin.headers,
    )
    assert r.status_code == 422, r.text


async def _seed_duplicates(env: Env) -> dict[str, dict[str, Any]]:
    person = await env.node_type("Person")
    org = await env.node_type("Organization")
    demo = (await _create(env, person["key"], "Demo PM", aliases=["D. PM"])).json()
    archived = (await _create(env, person["key"], "Archived Person")).json()
    r = await env.client.post(
        f"{env.root}/nodes/{archived['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{archived["version"]}"'},
    )
    assert r.status_code == 200, r.text
    org_node = (await _create(env, org["key"], "Demo PM")).json()
    return {"person": person, "org": org, "demo": demo, "archived": archived, "org_node": org_node}


async def test_possible_duplicates_name_key_rules(env: Env) -> None:
    s = await _seed_duplicates(env)
    person, demo = s["person"]["key"], s["demo"]

    r = await _dups(env, type=person, name="  demo   PM ")
    assert r.status_code == 200, r.text
    [item] = r.json()["items"]
    assert item["id"] == demo["id"]
    assert item["display_name"] == "Demo PM"
    assert item["type"]["key"] == person
    assert item["matched_on"] == "display_name"
    assert item["matched_term"] == "Demo PM"

    r = await _dups(env, type=person, name="Somebody Else", alias="d. pm")
    assert r.status_code == 200, r.text
    [item] = r.json()["items"]
    assert (item["id"], item["matched_on"], item["matched_term"]) == (demo["id"], "alias", "D. PM")

    r = await _dups(env, type=person, name="Archived Person")
    assert r.status_code == 200, r.text
    assert r.json()["items"] == []

    r = await _dups(env, type=s["org"]["key"], name="Demo PM")
    assert [i["id"] for i in r.json()["items"]] == [s["org_node"]["id"]]

    r = await _dups(env, type="nope", name="Demo PM")
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "unknown_node_type"

    r = await _dups(env, type=person, name="   ")
    assert r.status_code == 422, r.text
    r = await _dups(env, type=person, name="Demo", alias=[f"A{i}" for i in range(21)])
    assert r.status_code == 422, r.text
    assert (["query", "alias"], "too_many_items") in _errors(r)


async def test_possible_duplicates_requires_membership(env: Env, client: AsyncClient) -> None:
    await _seed_duplicates(env)
    outsider = await create_test_session("outsider@synthetic.test")
    r = await client.get(
        f"{env.root}/nodes/possible-duplicates",
        params={"type": "person", "name": "Demo PM"},
        headers=outsider.cookies,
    )
    assert r.status_code == 404, r.text


async def test_create_with_duplicate_requires_acknowledgement(env: Env, owner_db: OwnerDB) -> None:
    s = await _seed_duplicates(env)
    before = await _node_count(owner_db, env.ws)
    r = await _create(env, s["person"]["key"], "demo pm")
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["type"] == "confirmation_required"
    assert body["code"] == "possible_duplicate"
    assert body["conflicting_ids"] == [s["demo"]["id"]]
    assert await _node_count(owner_db, env.ws) == before

    r = await _create(env, s["person"]["key"], "demo pm", acknowledge_duplicates=True)
    assert r.status_code == 201, r.text
    assert await _node_count(owner_db, env.ws) == before + 1


async def test_create_alias_matching_existing_name_is_a_duplicate(env: Env) -> None:
    s = await _seed_duplicates(env)
    r = await _create(env, s["person"]["key"], "Other", aliases=["Demo PM"])
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "possible_duplicate"
    assert r.json()["conflicting_ids"] == [s["demo"]["id"]]


async def test_possible_duplicates_foreign_workspace_invisible(
    env: Env, client: AsyncClient
) -> None:
    person = await env.node_type("Person")
    other_admin = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other_admin, "Synthetic B")
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types",
        json={"label": "Person"},
        headers=other_admin.headers,
    )
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": "person", "display_name": "Demo PM", "aliases": ["D. PM"]},
        headers=other_admin.headers,
    )
    assert r.status_code == 201, r.text

    r = await _dups(env, type=person["key"], name="Demo PM", alias="D. PM")
    assert r.status_code == 200, r.text
    assert r.json()["items"] == []
    r = await _create(env, person["key"], "Demo PM", aliases=["D. PM"])
    assert r.status_code == 201, r.text


async def test_delete_cascades_aliases(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    node = (await _create(env, person["key"], "Demo PM", aliases=["D. PM", "PM Demo"])).json()
    assert len(await _alias_rows(owner_db, env.ws)) == 2
    r = await env.client.get(f"{env.root}/nodes/{node['id']}/impact", headers=env.editor.cookies)
    impact = r.json()
    r = await env.client.post(
        f"{env.root}/nodes/{node['id']}/delete",
        json={"confirm_fingerprint": impact["fingerprint"]},
        headers={**env.editor.headers, "If-Match": f'"{impact["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert await _alias_rows(owner_db, env.ws) == []


async def test_duplicate_match_alias_to_alias_and_name_to_alias(env: Env) -> None:
    s = await _seed_duplicates(env)
    person, demo = s["person"]["key"], s["demo"]

    # Candidate name against an existing alias.
    r = await _dups(env, type=person, name=" d.   PM ")
    [item] = r.json()["items"]
    assert (item["id"], item["matched_on"], item["matched_term"]) == (demo["id"], "alias", "D. PM")
    r = await _create(env, person, "d. pm")
    assert r.status_code == 409, r.text
    assert r.json()["conflicting_ids"] == [demo["id"]]

    # Candidate alias against an existing alias.
    r = await _create(env, person, "Unrelated Name", aliases=["D.  pm"])
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "possible_duplicate"
    assert r.json()["conflicting_ids"] == [demo["id"]]


async def test_duplicate_candidates_capped_at_ten(env: Env) -> None:
    person = await env.node_type("Person")
    ids: list[str] = []
    for _ in range(12):
        r = await _create(env, person["key"], "Synthetic Twin", acknowledge_duplicates=True)
        assert r.status_code == 201, r.text
        ids.append(r.json()["id"])
    r = await _dups(env, type=person["key"], name="synthetic twin")
    assert r.status_code == 200, r.text
    assert len(r.json()["items"]) == 10
    r = await _create(env, person["key"], "Synthetic Twin")
    assert r.status_code == 409, r.text
    conflicting = r.json()["conflicting_ids"]
    assert len(conflicting) == 10 and set(conflicting) <= set(ids)


async def test_create_with_archived_nodes_name_is_not_a_duplicate(env: Env) -> None:
    s = await _seed_duplicates(env)
    r = await _create(env, s["person"]["key"], "archived person")
    assert r.status_code == 201, r.text


async def test_alias_patch_with_stale_if_match_conflicts(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    node = (await _create(env, person["key"], "Demo PM", aliases=["Keep Me"])).json()
    current = (await _patch(env, node, {"display_name": "Demo PM Renamed"})).json()
    r = await _patch(env, node, {"aliases": ["Lost Edit"]})  # node carries the old version
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "version_conflict"
    after = await _get(env, node["id"])
    assert after["aliases"] == ["Keep Me"]
    assert after["version"] == current["version"]
    assert [a["alias"] for a in await _alias_rows(owner_db, env.ws)] == ["Keep Me"]


async def test_possible_duplicate_409_writes_nothing(env: Env, owner_db: OwnerDB) -> None:
    s = await _seed_duplicates(env)
    ws = uuid.UUID(env.ws)

    async def counts() -> tuple[int, int, int]:
        [row] = await owner_db.fetch(
            "SELECT (SELECT count(*) FROM node) AS n, (SELECT count(*) FROM node_alias) AS a, "
            "(SELECT count(*) FROM audit_event) AS e",
            None,
            ws,
        )
        return int(row["n"]), int(row["a"]), int(row["e"])

    before = await counts()
    r = await _create(env, s["person"]["key"], "Demo PM", aliases=["Fresh Alias", "Another One"])
    assert r.status_code == 409, r.text
    assert await counts() == before
