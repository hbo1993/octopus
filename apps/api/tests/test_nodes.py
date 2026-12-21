from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.commands import bus
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, group_category
from tests.test_workspaces import create_ws


def val(v: Any) -> dict[str, Any]:
    return {"state": "value", "value": v}


EMPTY = {"state": "empty"}
NONE = {"state": "none"}


class Env:
    def __init__(
        self,
        client: AsyncClient,
        admin: SignedInUser,
        editor: SignedInUser,
        ws: str,
        mode: str | None = None,
    ):
        self.client, self.admin, self.editor, self.ws = client, admin, editor, ws
        self.root = f"/api/v1/workspaces/{ws}"
        self.types: dict[str, str] = {}
        # Save mode sent on node create/update; None sends nothing (the API default, active).
        self.mode = mode

    async def admin_post(self, path: str, json: Any = None, version: int | None = None) -> Any:
        h = dict(self.admin.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        return await self.client.post(f"{self.root}{path}", json=json, headers=h)

    async def admin_patch(self, path: str, json: Any, version: int) -> Any:
        h = {**self.admin.headers, "If-Match": f'"{version}"'}
        return await self.client.patch(f"{self.root}{path}", json=json, headers=h)

    async def make_type(self, label: str, props: list[dict[str, Any]]) -> dict[str, Any]:
        r = await self.admin_post("/node-types", {"label": label})
        assert r.status_code == 201, r.text
        nt = r.json()
        for p in props:
            r = await self.admin_post(f"/node-types/{nt['id']}/properties", p)
            assert r.status_code == 201, r.text
        return (
            await self.client.get(f"{self.root}/node-types", headers=self.admin.cookies)
        ).json()[-1] | {"id": nt["id"], "key": nt["key"]}

    async def create(
        self,
        type_key: str,
        name: str,
        props: dict[str, Any] | None = None,
        who: str = "editor",
        mode: str | None = None,
    ) -> Any:
        user = self.editor if who == "editor" else self.admin
        body: dict[str, Any] = {"node_type_key": type_key, "display_name": name}
        body["properties"] = props or {}
        if (mode := mode or self.mode) is not None:
            body["mode"] = mode
        return await self.client.post(f"{self.root}/nodes", json=body, headers=user.headers)

    async def patch(
        self,
        node_id: str,
        body: Any,
        version: int | None,
        who: str = "editor",
        mode: str | None = None,
    ) -> Any:
        user = self.editor if who == "editor" else self.admin
        h = dict(user.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        if (mode := mode or self.mode) is not None and isinstance(body, dict):
            body = {**body, "mode": mode}  # pyright: ignore[reportUnknownVariableType]
        return await self.client.patch(f"{self.root}/nodes/{node_id}", json=body, headers=h)

    async def act(self, node_id: str, action: str, version: int) -> Any:
        h = {**self.editor.headers, "If-Match": f'"{version}"'}
        return await self.client.post(f"{self.root}/nodes/{node_id}/{action}", headers=h)

    async def get(self, node_id: str) -> Any:
        return await self.client.get(f"{self.root}/nodes/{node_id}", headers=self.admin.cookies)

    async def list(self, **params: Any) -> Any:
        return await self.client.get(
            f"{self.root}/nodes", params=params, headers=self.admin.cookies
        )


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    ws = await create_ws(client, admin)
    r = await client.post(
        f"/api/v1/workspaces/{ws}/members",
        json={"email": editor.email, "role": "editor", "reason": "Synthetic setup"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    # The CP2 suites below exercise validation, concurrency and audit on a type with a required
    # property, mostly on incomplete records, so they save as drafts (the CP2 lenient save).
    # Active-save rejection is covered in test_nodes_save_mode.py.
    return Env(client, admin, editor, ws, mode="draft")


STAKEHOLDER_PROPS: list[dict[str, Any]] = [
    {"label": "Title", "datatype": "short_text", "required_for_complete": True},
    {"label": "Budget", "datatype": "number"},
    {"label": "Active", "datatype": "boolean"},
    {
        "label": "Stage",
        "datatype": "single_select",
        "options": [{"label": "Early"}, {"label": "Late"}],
    },
    {"label": "Phase2 Owner", "datatype": "short_text"},
]


@pytest.fixture
async def stake(env: Env) -> dict[str, Any]:
    return await env.make_type("Stakeholder", STAKEHOLDER_PROPS)


async def test_editor_creates_node_with_valid_properties(env: Env, stake: dict[str, Any]) -> None:
    r = await env.create(
        stake["key"],
        "Ada Synthetic",
        {"title": val("Director"), "budget": val("12.50"), "active": val(True)},
    )
    assert r.status_code == 201, r.text
    node = r.json()
    assert node["display_name"] == "Ada Synthetic"
    assert node["type"]["key"] == "stakeholder"
    assert node["version"] == 1
    assert node["lifecycle"] == "active"
    assert node["claim"]["claim_type"] == "fact"
    assert node["claim"]["origin"] == "manual"
    assert node["claim"]["asserted_by"] == str(env.editor.user_id)
    assert node["properties"]["budget"]["value"] == "12.5"  # canonical decimal
    assert node["properties"]["active"]["value"] is True
    assert "stage" not in node["properties"]  # unknown properties are absent
    got = (await env.get(node["id"])).json()
    assert got == node


async def test_node_groups_are_ordered_versioned_and_returned_on_the_graph(
    env: Env, stake: dict[str, Any]
) -> None:
    node = (await env.create(stake["key"], "Grouped Synthetic")).json()
    assert node["groups"] == []
    for name in ("Delivery Partner A", "Demo Client"):
        await group_category(
            env.client, env.root, env.admin, f"{name} kind", [stake["id"]], (name,)
        )
    invalid = await env.patch(node["id"], {"groups": ["Unknown group"]}, node["version"])
    assert invalid.status_code == 422
    response = await env.patch(
        node["id"],
        {"groups": [" Delivery Partner A ", "delivery partner a", "Demo Client"]},
        node["version"],
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["groups"] == ["Delivery Partner A", "Demo Client"]
    assert updated["version"] == node["version"] + 1
    graph = await env.client.get(
        f"{env.root}/graph/neighbourhood", params={"focus": node["id"]}, headers=env.admin.cookies
    )
    assert graph.status_code == 200, graph.text
    assert graph.json()["nodes"][0]["groups"] == updated["groups"]
    stale = await env.patch(node["id"], {"groups": []}, node["version"])
    assert stale.status_code == 409


async def test_group_rename_updates_every_membership_and_preserves_order(
    env: Env, stake: dict[str, Any]
) -> None:
    partners = await group_category(env.client, env.root, env.admin, "Partner", [stake["id"]])
    await group_category(env.client, env.root, env.admin, "Course", [stake["id"]], ("Training",))
    original = (
        await env.admin_post("/groups", {"name": "Partner A", "category_id": partners["id"]})
    ).json()
    first = (await env.create(stake["key"], "First Member")).json()
    second = (await env.create(stake["key"], "Second Member")).json()
    outsider = (await env.create(stake["key"], "Non Member")).json()
    for node, groups in ((first, ["Partner A", "Training"]), (second, ["Training", "Partner A"])):
        patch = await env.patch(node["id"], {"groups": groups}, node["version"])
        assert patch.status_code == 200, patch.text
    archived = await env.act(second["id"], "archive", second["version"] + 1)
    assert archived.status_code == 200, archived.text

    path = f"/groups/{original['id']}"
    duplicate = await env.admin_patch(path, {"name": "training"}, original["version"])
    assert duplicate.status_code == 422
    assert (await env.get(first["id"])).json()["groups"] == ["Partner A", "Training"]

    rename = await env.admin_patch(
        path, {"name": "Partner North", "orientation": "horizontal"}, original["version"]
    )
    assert rename.status_code == 200, rename.text
    assert rename.json()["orientation"] == "horizontal"
    active = (await env.get(first["id"])).json()
    assert active["groups"] == ["Partner North", "Training"]
    assert active["version"] == first["version"] + 2
    saved_archived = (await env.get(second["id"])).json()
    assert saved_archived["groups"] == ["Training", "Partner North"]
    assert saved_archived["lifecycle"] == "archived"
    assert (await env.get(outsider["id"])).json()["version"] == outsider["version"]

    stale = await env.admin_patch(path, {"name": "Stale"}, original["version"])
    assert stale.status_code == 409


async def test_invalid_property_422_with_field_loc(env: Env, stake: dict[str, Any]) -> None:
    r = await env.create(stake["key"], "X", {"budget": val("1e3"), "nope": val("x")})
    assert r.status_code == 422
    body = r.json()
    assert body["type"] == "validation_failed"
    locs = {(tuple(e["loc"]), e["code"]) for e in body["errors"]}
    assert (("properties", "budget", "value"), "invalid_format") in locs
    assert (("properties", "nope"), "unknown_property") in locs
    assert "1e3" not in r.text


async def test_viewer_cannot_create(client: AsyncClient, env: Env, stake: dict[str, Any]) -> None:
    viewer = await create_test_session("viewer@synthetic.test")
    r = await env.admin_post(
        "/members", {"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"}
    )
    assert r.status_code == 201
    r = await client.post(
        f"{env.root}/nodes",
        json={"node_type_key": stake["key"], "display_name": "Nope"},
        headers=viewer.headers,
    )
    assert r.status_code == 403
    assert r.json()["type"] == "forbidden_action"


async def test_draft_when_required_missing_and_complete_when_filled(
    env: Env, stake: dict[str, Any]
) -> None:
    # The env saves in draft mode by default, so is_draft alone would hold vacuously: check the
    # stored intent and the missing required keys instead.
    node = (await env.create(stake["key"], "Draftee")).json()
    assert node["saved_as_draft"] is True
    assert node["missing_required"] == ["title"]
    r = await env.patch(
        node["id"], {"properties": {"title": val("Lead")}}, node["version"], mode="active"
    )
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is False
    assert r.json()["saved_as_draft"] is False
    assert r.json()["missing_required"] == []
    assert r.json()["version"] == 2
    r2 = await env.patch(node["id"], {"properties": {"title": None}}, 2)
    assert r2.status_code == 200, r2.text
    assert r2.json()["saved_as_draft"] is True
    assert r2.json()["missing_required"] == ["title"]


async def test_update_supersedes_old_value(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    node = (await env.create(stake["key"], "Sup", {"title": val("A")})).json()
    r = await env.patch(node["id"], {"properties": {"title": val("B")}}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["properties"]["title"]["value"] == "B"
    ws = uuid.UUID(env.ws)
    rows = await owner_db.fetch(
        "SELECT pv.id, pv.lifecycle, pv.value, pv.superseded_by_id FROM property_value pv "
        "JOIN property_def pd ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
        "WHERE pd.key = 'title' AND pv.node_id = :n ORDER BY pv.recorded_at, pv.value::text",
        {"n": uuid.UUID(node["id"])},
        workspace_id=ws,
    )
    by_life = {r["lifecycle"]: r for r in rows}
    assert sorted(by_life) == ["active", "superseded"]
    assert len(rows) == 2
    assert by_life["superseded"]["value"] == "A"
    assert by_life["superseded"]["superseded_by_id"] == by_life["active"]["id"]
    assert by_life["active"]["value"] == "B"


async def test_clear_to_unknown_archives_value(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    node = (await env.create(stake["key"], "Clr", {"budget": val("5")})).json()
    r = await env.patch(node["id"], {"properties": {"budget": None}}, 1)
    assert r.status_code == 200
    assert "budget" not in r.json()["properties"]
    assert "budget" not in (await env.get(node["id"])).json()["properties"]
    rows = await owner_db.fetch(
        "SELECT lifecycle FROM property_value WHERE node_id = :n",
        {"n": uuid.UUID(node["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert [r["lifecycle"] for r in rows] == ["archived"]
    # clearing an already-unknown property is a no-op
    again = await env.patch(node["id"], {"properties": {"budget": None}}, 2)
    assert again.json()["version"] == 2


async def test_empty_and_none_states_roundtrip(env: Env, stake: dict[str, Any]) -> None:
    node = (
        await env.create(
            stake["key"], "States", {"budget": EMPTY, "active": NONE, "title": val("t")}
        )
    ).json()
    props = node["properties"]
    assert props["budget"]["state"] == "empty"
    assert "value" not in props["budget"]
    assert props["active"]["state"] == "none"
    assert "value" not in props["active"]
    got = (await env.get(node["id"])).json()["properties"]
    assert got["budget"]["state"] == "empty" and got["active"]["state"] == "none"
    # empty -> value supersedes: a new row (new id) with the next row version
    before = props["budget"]
    r = await env.patch(node["id"], {"properties": {"budget": val("0")}}, 1)
    after = r.json()["properties"]["budget"]
    assert (after["state"], after["value"]) == ("value", "0")
    assert after["id"] != before["id"]
    assert after["version"] == before["version"] + 1
    # value -> none and none -> empty supersede the same way
    r = await env.patch(node["id"], {"properties": {"budget": NONE, "active": EMPTY}}, 2)
    budget, active = r.json()["properties"]["budget"], r.json()["properties"]["active"]
    assert budget["state"] == "none" and budget["id"] != after["id"]
    assert budget["version"] == after["version"] + 1
    assert active["state"] == "empty" and active["id"] != props["active"]["id"]
    assert active["version"] == props["active"]["version"] + 1
    # re-sending the same state is a no-op (same row, same version)
    r = await env.patch(node["id"], {"properties": {"budget": NONE}}, 3)
    assert r.json()["version"] == 3 and r.json()["properties"]["budget"] == budget


async def test_noop_update_keeps_version(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    node = (await env.create(stake["key"], "Same", {"title": val("T"), "budget": val("1")})).json()
    ws = uuid.UUID(env.ws)

    async def audits() -> int:
        return len(await owner_db.fetch("SELECT id FROM audit_event", workspace_id=ws))

    before = await audits()
    r = await env.patch(
        node["id"],
        {"display_name": "Same", "properties": {"title": val("T"), "budget": val("1")}},
        1,
    )
    assert r.status_code == 200, r.text
    assert r.json() == node
    assert await audits() == before
    r = await env.patch(node["id"], {}, 1)
    assert r.json()["version"] == 1
    assert await audits() == before
    # a real change still bumps once and audits once
    r = await env.patch(node["id"], {"display_name": "Renamed"}, 1)
    assert r.json()["version"] == 2
    assert await audits() == before + 1


async def test_stale_if_match_conflicts(env: Env, stake: dict[str, Any]) -> None:
    node = (await env.create(stake["key"], "Race")).json()
    ok = await env.patch(node["id"], {"display_name": "First"}, 1)
    assert ok.status_code == 200
    stale = await env.patch(node["id"], {"display_name": "Second"}, 1)
    assert stale.status_code == 409
    assert stale.json()["type"] == "version_conflict"
    assert stale.json()["current_version"] == 2
    assert (await env.get(node["id"])).json()["display_name"] == "First"
    missing = await env.patch(node["id"], {"display_name": "X"}, None)
    assert missing.status_code == 422
    assert missing.json()["detail"] == "If-Match required"


async def test_deprecated_option_kept_on_unrelated_edit(env: Env, stake: dict[str, Any]) -> None:
    node = (
        await env.create(stake["key"], "Dep", {"stage": val("early"), "title": val("t")})
    ).json()
    stage_def = next(p for p in stake["properties"] if p["key"] == "stage")
    r = await env.admin_patch(
        f"/node-types/{stake['id']}/properties/{stage_def['id']}",
        {"deprecate_option_keys": ["early"]},
        stage_def["version"],
    )
    assert r.status_code == 200, r.text
    got = (await env.get(node["id"])).json()
    assert got["properties"]["stage"]["deprecated_option"] is True
    assert "deprecated_option" not in got["properties"]["title"]
    # unrelated edit and re-submitting the unchanged deprecated value both succeed
    r = await env.patch(node["id"], {"properties": {"budget": val("3")}}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["properties"]["stage"]["value"] == "early"
    assert r.json()["properties"]["stage"]["deprecated_option"] is True
    r = await env.patch(node["id"], {"properties": {"stage": val("early")}}, 2)
    assert r.status_code == 200 and r.json()["version"] == 2
    # choosing it anew on another node fails
    other = await env.create(stake["key"], "Dep2", {"stage": val("early")})
    assert other.status_code == 422
    assert other.json()["errors"][0]["code"] == "deprecated_option"
    # switching away works and drops the flag
    r = await env.patch(node["id"], {"properties": {"stage": val("late")}}, 2)
    assert "deprecated_option" not in r.json()["properties"]["stage"]


async def test_archived_node_type_rejects_new_nodes(env: Env, stake: dict[str, Any]) -> None:
    existing = (await env.create(stake["key"], "Before")).json()
    r = await env.admin_post(f"/node-types/{stake['id']}/archive", version=stake["version"])
    assert r.status_code == 200
    r = await env.create(stake["key"], "After")
    assert r.status_code == 422
    assert r.json()["type"] == "validation_failed"
    assert r.json()["code"] == "node_type_archived"
    # existing nodes stay editable
    r = await env.patch(existing["id"], {"display_name": "Still editable"}, 1)
    assert r.status_code == 200


async def test_archive_and_restore_node(env: Env, stake: dict[str, Any]) -> None:
    node = (await env.create(stake["key"], "Arch")).json()
    r = await env.act(node["id"], "archive", 1)
    assert r.status_code == 200, r.text
    assert r.json()["lifecycle"] == "archived"
    assert r.json()["version"] == 2
    ids = [n["id"] for n in (await env.list()).json()["items"]]
    assert node["id"] not in ids
    ids = [n["id"] for n in (await env.list(include_archived="true")).json()["items"]]
    assert node["id"] in ids
    r = await env.patch(node["id"], {"display_name": "Nope"}, 2)
    assert r.status_code == 422
    assert r.json()["code"] == "node_archived"
    assert (await env.act(node["id"], "archive", 2)).status_code == 422  # already archived
    r = await env.act(node["id"], "restore", 2)
    assert r.status_code == 200 and r.json()["lifecycle"] == "active"
    assert node["id"] in [n["id"] for n in (await env.list()).json()["items"]]
    assert (await env.patch(node["id"], {"display_name": "Back"}, 3)).status_code == 200
    assert (await env.act(node["id"], "restore", 4)).status_code == 422  # not archived


async def test_list_filters_search_and_paginates(env: Env, stake: dict[str, Any]) -> None:
    other = await env.make_type("Initiative", [])
    names = ["bravo", "Alpha", "charlie", "Delta 50% done", "echo_x", "Foxtrot", "golf\\x"]
    for n in names:
        assert (await env.create(stake["key"], n)).status_code == 201
    assert (await env.create(other["key"], "Other kind")).status_code == 201

    seen: list[str] = []
    cursor = None
    pages = 0
    while True:
        params: dict[str, Any] = {"type": stake["key"], "limit": 3}
        if cursor:
            params["cursor"] = cursor
        page = (await env.list(**params)).json()
        pages += 1
        seen += [n["display_name"] for n in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert pages == 3
    assert len(seen) == len(set(seen)) == 7
    assert seen == sorted(names, key=str.lower)

    first = (await env.list(type=stake["key"])).json()["items"][0]
    assert set(first) == {
        "id",
        "starts_on",
        "groups",
        "power_interest",
        "event_status",
        "is_important",
        "event_channel_id",
        "milestone_status",
        "type",
        "display_name",
        "is_draft",
        "saved_as_draft",
        "lifecycle",
        "updated_at",
        "version",
        "claim",
    }
    assert first["starts_on"] is None
    assert set(first["type"]) == {"id", "key", "label"}

    def found(page: Any) -> list[str]:
        return [n["display_name"] for n in page.json()["items"]]

    assert found(await env.list(q="50%")) == ["Delta 50% done"]
    assert found(await env.list(q="%")) == ["Delta 50% done"]  # literal, not a wildcard
    assert found(await env.list(q="_x")) == ["echo_x"]
    assert found(await env.list(q="\\")) == ["golf\\x"]
    assert found(await env.list(q="ALPHA")) == ["Alpha"]
    assert found(await env.list(type=other["key"])) == ["Other kind"]
    assert (await env.list(type="nonexistent")).json()["items"] == []
    for bad in ({"limit": 0}, {"limit": 201}):
        assert (await env.list(**bad)).status_code == 422
    for cur in ("not-base64!!", "e30", "eyJuIjoxfQ"):
        r = await env.list(cursor=cur)
        assert r.status_code == 422, cur
        assert r.json()["type"] == "validation_failed"


async def test_foreign_ids_not_found(client: AsyncClient, env: Env, stake: dict[str, Any]) -> None:
    other_admin = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other_admin)
    base_b = f"/api/v1/workspaces/{ws_b}"
    r = await client.post(
        f"{base_b}/node-types", json={"label": "Thing"}, headers=other_admin.headers
    )
    type_b = r.json()
    r = await client.post(
        f"{base_b}/nodes",
        json={"node_type_key": type_b["key"], "display_name": "Foreign"},
        headers=other_admin.headers,
    )
    node_b = r.json()
    rand = str(uuid.uuid4())

    async def probe(node_id: str) -> list[Any]:
        out: list[Any] = []
        get = await env.get(node_id)
        out.append((get.status_code, get.json()))
        for method, path, body in (
            ("PATCH", f"/nodes/{node_id}", {"display_name": "x"}),
            ("POST", f"/nodes/{node_id}/archive", None),
            ("POST", f"/nodes/{node_id}/restore", None),
        ):
            h = {**env.editor.headers, "If-Match": '"1"'}
            r = await client.request(method, f"{env.root}{path}", json=body, headers=h)
            out.append((r.status_code, r.json()))
        return out

    foreign, missing = await probe(node_b["id"]), await probe(rand)
    assert foreign == missing
    assert all(code == 404 for code, _ in foreign)
    # a type id used as a node id, and a foreign type key in the create body
    assert (await env.get(type_b["id"])).status_code == 404
    r1 = await env.create(type_b["key"], "Smuggled")
    r2 = await env.create("random_key", "Smuggled")
    not_found = {"type": "not_found", "title": "Not found", "status": 404}
    assert (r1.status_code, r1.json()) == (404, not_found)
    assert (r2.status_code, r2.json()) == (404, not_found)
    # the foreign workspace is not touched and B's list is not visible via A
    assert (await env.list()).json()["items"] == []


async def test_audit_has_keys_only(env: Env, stake: dict[str, Any], owner_db: OwnerDB) -> None:
    secret = "Zebra-Confidential-Value"
    node = (
        await env.create(
            stake["key"], "Audit Subject Name", {"title": val(secret), "phase2_owner": val(secret)}
        )
    ).json()
    await env.patch(
        node["id"],
        {"display_name": "Renamed Subject", "properties": {"budget": val("7431.5019")}},
        1,
    )
    await env.patch(node["id"], {"properties": {"title": None}}, 2)
    await env.act(node["id"], "archive", 3)
    await env.act(node["id"], "restore", 4)
    ws = uuid.UUID(env.ws)
    rows = await owner_db.fetch(
        "SELECT command, field_keys, target_ids, actor_id, request_id, source, "
        "CAST(audit_event.* AS text) AS everything "
        "FROM audit_event WHERE command LIKE 'graph.%' ORDER BY occurred_at",
        workspace_id=ws,
    )
    assert [r["command"] for r in rows] == [
        "graph.create_node",
        "graph.update_node",
        "graph.update_node",
        "graph.archive_node",
        "graph.restore_node",
    ]
    assert rows[0]["field_keys"] == ["display_name", "phase2_owner", "title"]
    assert rows[1]["field_keys"] == ["display_name", "budget"]
    assert rows[2]["field_keys"] == ["title"]
    assert rows[3]["field_keys"] == rows[4]["field_keys"] == ["lifecycle"]
    assert all(r["target_ids"] == [uuid.UUID(node["id"])] for r in rows)
    for r in rows:
        for needle in (secret, "Audit Subject Name", "Renamed Subject", "7431.5019"):
            assert needle not in r["everything"].replace(str(r["request_id"]), "")


async def test_create_rolls_back_atomically(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB, monkeypatch: pytest.MonkeyPatch
) -> None:
    ws = uuid.UUID(env.ws)

    async def counts() -> tuple[int, int, int]:
        n = await owner_db.fetch("SELECT id FROM node", workspace_id=ws)
        v = await owner_db.fetch("SELECT id FROM property_value", workspace_id=ws)
        a = await owner_db.fetch(
            "SELECT id FROM audit_event WHERE command LIKE 'graph.%'", workspace_id=ws
        )
        return len(n), len(v), len(a)

    r = await env.create(stake["key"], "Bad", {"title": val("ok"), "budget": val("NaN")})
    assert r.status_code == 422
    assert await counts() == (0, 0, 0)

    async def boom(*_: Any, **__: Any) -> None:
        raise RuntimeError("forced failure after the handler ran")

    monkeypatch.setattr(bus, "append_audit", boom)
    with pytest.raises(RuntimeError):
        await env.create(stake["key"], "Late failure", {"title": val("ok")})
    assert await counts() == (0, 0, 0)


async def test_required_flag_recomputes_draft(env: Env, stake: dict[str, Any]) -> None:
    node = (await env.create(stake["key"], "Flag", {"title": val("t")}, mode="active")).json()
    assert node["is_draft"] is False
    budget = next(p for p in stake["properties"] if p["key"] == "budget")
    r = await env.admin_patch(
        f"/node-types/{stake['id']}/properties/{budget['id']}",
        {"required_for_complete": True},
        budget["version"],
    )
    assert r.status_code == 200
    got = (await env.get(node["id"])).json()
    assert got["is_draft"] is True
    assert got["properties"] == node["properties"]
    assert got["version"] == 1  # values and node version untouched
    r = await env.admin_patch(
        f"/node-types/{stake['id']}/properties/{budget['id']}",
        {"required_for_complete": False},
        r.json()["version"],
    )
    # It was a draft only because it was incomplete (saved active): loosening restores it.
    got = (await env.get(node["id"])).json()
    assert got["is_draft"] is False and got["saved_as_draft"] is False


async def test_display_name_validation(env: Env, stake: dict[str, Any]) -> None:
    for bad in ("", "   ", "x" * 301):
        r = await env.create(stake["key"], bad)
        assert r.status_code == 422, bad
    ok = await env.create(stake["key"], "  Padded  ")
    assert ok.json()["display_name"] == "Padded"
    r = await env.patch(ok.json()["id"], {"display_name": " "}, 1)
    assert r.status_code == 422


# ---- serialization of node writes with ontology changes (policy lock "share") ---------------


async def _ontology_tx_open(env: Env, stake: dict[str, Any], key: str, **change: Any) -> Any:
    """Context-managed, uncommitted ontology change (same handler the HTTP route dispatches)."""
    from octopus.modules.ontology.commands import UpdatePropertyDef, handle_update_property_def

    prop = next(p for p in stake["properties"] if p["key"] == key)
    cmd = UpdatePropertyDef(
        node_type_id=uuid.UUID(stake["id"]),
        property_def_id=uuid.UUID(prop["id"]),
        expected_version=prop["version"],
        **change,
    )
    ctx = bus.WorkspaceContext(
        workspace_id=uuid.UUID(env.ws), user_id=env.admin.user_id, role="admin", request_id="r-1"
    )
    return cmd, ctx, handle_update_property_def


async def test_create_node_waits_for_in_flight_required_change(
    env: Env, stake: dict[str, Any]
) -> None:
    import asyncio

    from octopus.platform.db import workspace_session
    from tests.test_membership import _wait_for_lock_waiter  # pyright: ignore[reportPrivateUsage]

    cmd, ctx, handler = await _ontology_tx_open(env, stake, "budget", required_for_complete=True)
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        await handler(s, ctx, cmd)  # uncommitted: bumps revision, marks budget required
        task = asyncio.create_task(
            env.create(stake["key"], "Racer", {"title": val("t")}, mode="active")
        )
        await _wait_for_lock_waiter()
        assert not task.done()
    r = await task
    # Validated against the committed ontology: budget is now required, so an active save fails.
    assert r.status_code == 422, r.text
    assert [(e["loc"], e["code"]) for e in r.json()["errors"]] == [
        (["properties", "budget"], "missing_required")
    ]
    r = await env.create(stake["key"], "Racer", {"title": val("t")}, mode="draft")
    assert r.status_code == 201 and r.json()["missing_required"] == ["budget"]


async def test_ontology_change_waits_for_in_flight_node_write(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    import asyncio

    from sqlalchemy import text

    from octopus.platform.db import workspace_session
    from tests.test_membership import _wait_for_lock_waiter  # pyright: ignore[reportPrivateUsage]

    ws, uid = uuid.UUID(env.ws), env.admin.user_id
    budget = next(p for p in stake["properties"] if p["key"] == "budget")
    async with workspace_session(ws, uid) as s:
        # An in-flight node write: same workspace lock as dispatch() takes for graph.* commands.
        await s.execute(text("SELECT id FROM workspace WHERE id = :ws FOR SHARE"), {"ws": ws})
        await s.execute(
            text(
                "INSERT INTO node (workspace_id, id, node_type_id, display_name, is_draft, "
                "created_by, updated_by, asserted_by) VALUES (:ws, :id, :nt, 'Inflight', false, "
                ":u, :u, :u)"
            ),
            {"ws": ws, "id": uuid.uuid4(), "nt": uuid.UUID(stake["id"]), "u": uid},
        )
        task = asyncio.create_task(
            env.admin_patch(
                f"/node-types/{stake['id']}/properties/{budget['id']}",
                {"required_for_complete": True},
                budget["version"],
            )
        )
        await _wait_for_lock_waiter()
        assert not task.done()
    assert (await task).status_code == 200
    rows = await owner_db.fetch("SELECT is_draft FROM node", workspace_id=ws, user_id=uid)
    assert rows == [{"is_draft": True}]  # the recompute saw the committed node


async def test_create_node_cannot_choose_option_deprecated_in_flight(
    env: Env, stake: dict[str, Any]
) -> None:
    import asyncio

    from octopus.platform.db import workspace_session
    from tests.test_membership import _wait_for_lock_waiter  # pyright: ignore[reportPrivateUsage]

    cmd, ctx, handler = await _ontology_tx_open(
        env, stake, "stage", deprecate_option_keys=["early"]
    )
    async with workspace_session(ctx.workspace_id, ctx.user_id) as s:
        await handler(s, ctx, cmd)
        task = asyncio.create_task(env.create(stake["key"], "Late", {"stage": val("early")}))
        await _wait_for_lock_waiter()
        assert not task.done()
    r = await task
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "deprecated_option"


# ---- CP2 security review: value hygiene, size caps, error text ------------------------------

BAD_TEXT = ["\u0000", "a\u0000b", "a\u0001b", "a\u001fb", "line\nbreak", "tab\there"]


@pytest.mark.parametrize("bad", BAD_TEXT)
async def test_display_name_rejects_control_characters(
    env: Env, stake: dict[str, Any], bad: str
) -> None:
    r = await env.create(stake["key"], f"Ada{bad}")
    assert r.status_code == 422, r.text
    assert r.json()["errors"][0]["code"] == "invalid_characters"
    ok = (await env.create(stake["key"], "Clean")).json()
    r = await env.patch(ok["id"], {"display_name": f"Bob{bad}"}, 1)
    assert r.status_code == 422, r.text
    assert r.json()["errors"][0]["code"] == "invalid_characters"


async def test_text_property_values_reject_control_characters(
    env: Env, stake: dict[str, Any]
) -> None:
    for bad in ("a\u0000b", "a\u0001b", "x\ny"):
        r = await env.create(stake["key"], "T", {"title": val(bad)})
        assert r.status_code == 422, r.text
        errs = r.json()["errors"]
        assert [(e["loc"], e["code"]) for e in errs] == [
            (["properties", "title", "value"], "invalid_characters")
        ]
    long = await env.make_type("Memo", [{"label": "Body", "datatype": "long_text"}])
    r = await env.create(long["key"], "M", {"body": val("line1\nline2\tx\r\n")})
    assert r.status_code == 201, r.text
    r = await env.create(long["key"], "M2", {"body": val("a\u0000b")})
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "invalid_characters"


async def test_search_and_filter_params_reject_control_characters(
    env: Env, stake: dict[str, Any]
) -> None:
    for params in ({"q": "a\u0000b"}, {"type": "a\u0000b"}):
        r = await env.list(**params)
        assert r.status_code == 422, r.text
    r = await env.create("a\u0000b", "X")
    assert r.status_code == 422


async def test_properties_map_is_capped(env: Env, stake: dict[str, Any]) -> None:
    many = {f"k{i}": NONE for i in range(101)}
    r = await env.create(stake["key"], "Many", many)
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "too_many_properties"
    node = (await env.create(stake["key"], "Ok")).json()
    r = await env.patch(node["id"], {"properties": many}, 1)
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "too_many_properties"
    # exactly at the cap still reaches property validation (unknown keys), not the cap error
    r = await env.create(stake["key"], "Cap", {f"k{i}": NONE for i in range(100)})
    assert r.status_code == 422
    assert {e["code"] for e in r.json()["errors"]} == {"unknown_property"}


async def test_unknown_key_errors_do_not_echo_long_keys(env: Env, stake: dict[str, Any]) -> None:
    long_key = "q" * 4000
    r = await env.create(stake["key"], "L", {long_key: NONE, "bad key!": NONE})
    assert r.status_code == 422
    assert long_key not in r.text and "bad key" not in r.text
    for e in r.json()["errors"]:
        assert e["code"] == "unknown_property"
        assert all(len(part) <= 63 for part in e["loc"])
    # also at the envelope level (request validation, before the compiler runs)
    r = await env.create(stake["key"], "L", {long_key: {"state": "bogus"}})
    assert r.status_code == 422
    assert long_key not in r.text
    assert all(len(part) <= 63 for e in r.json()["errors"] for part in e["loc"])


async def test_error_bodies_never_contain_submitted_values(env: Env, stake: dict[str, Any]) -> None:
    s = "DistinctiveSubmitted731"
    node = (await env.create(stake["key"], "N")).json()
    bodies: list[Any] = [
        {"node_type_key": stake["key"], "display_name": "N", "properties": {"title": {"state": s}}},
        {"node_type_key": stake["key"], "display_name": "N", "properties": {"title": s}},
        {"node_type_key": stake["key"], "display_name": "N", "properties": {"title": [s]}},
        {"node_type_key": stake["key"], "display_name": s * 100},
        {"node_type_key": s, "display_name": 5},
        {"node_type_key": stake["key"], "display_name": "N", "properties": {s * 5: NONE}},
        {"node_type_key": stake["key"], "display_name": "N", "properties": {"title": val(s * 300)}},
        {"node_type_key": stake["key"], "display_name": "N", "properties": {"budget": val(s)}},
        {"node_type_key": stake["key"], "display_name": "N", "unknown_field": s},
        {"node_type_key": stake["key"], "display_name": f"{s}\u0000"},
    ]
    for body in bodies:
        r = await env.client.post(f"{env.root}/nodes", json=body, headers=env.editor.headers)
        assert r.status_code == 422, r.text
        for err in r.json()["errors"]:
            assert set(err) == {"loc", "code", "msg"}
            assert s not in err["msg"] and s not in err["code"]
            assert all(len(p) <= 63 and s not in p for p in err["loc"] if p != "unknown_field")
        assert s not in r.json().get("detail", "")
    r = await env.patch(node["id"], {"properties": {"title": {"state": s}}}, 1)
    assert r.status_code == 422 and s not in r.text
    r = await env.client.post(
        f"{env.root}/nodes", content=f'{{"a": {s}', headers=env.editor.headers
    )
    assert r.status_code == 422 and s not in r.text


async def test_numbers_are_canonicalized_and_noop_on_same_value(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    node = (await env.create(stake["key"], "Dec", {"budget": val("007.50")})).json()
    assert node["properties"]["budget"]["value"] == "7.5"
    stored = await owner_db.fetch(
        "SELECT value FROM property_value WHERE node_id = :n",
        {"n": uuid.UUID(node["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert stored == [{"value": "7.5"}]
    for same in ("7.50", "07.5", "7.5000"):
        r = await env.patch(node["id"], {"properties": {"budget": val(same)}}, 1)
        assert r.status_code == 200, r.text
        assert r.json()["version"] == 1, same  # no-op: canonical values are equal
        assert r.json()["properties"]["budget"]["value"] == "7.5"
    r = await env.patch(node["id"], {"properties": {"budget": val("-0.0")}}, 1)
    assert r.json()["properties"]["budget"]["value"] == "0"
    assert r.json()["version"] == 2
    r = await env.patch(node["id"], {"properties": {"budget": val("0")}}, 2)
    assert r.json()["version"] == 2


@pytest.mark.parametrize("bad", ["", "   ", "     "])
async def test_empty_text_value_must_use_empty_state(
    env: Env, stake: dict[str, Any], bad: str
) -> None:
    r = await env.create(stake["key"], "E", {"title": val(bad)})
    assert r.status_code == 422
    assert r.json()["errors"] == [
        {
            "loc": ["properties", "title", "value"],
            "code": "use_empty_state",
            "msg": r.json()["errors"][0]["msg"],
        }
    ]
    assert (await env.create(stake["key"], "E2", {"title": EMPTY})).status_code == 201


async def test_empty_multi_select_must_use_empty_state(env: Env) -> None:
    t = await env.make_type(
        "Tagged",
        [{"label": "Tags", "datatype": "multi_select", "options": [{"label": "A"}]}],
    )
    r = await env.create(t["key"], "T", {"tags": val([])})
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "use_empty_state"
    assert (await env.create(t["key"], "T2", {"tags": EMPTY})).status_code == 201
    assert (await env.create(t["key"], "T3", {"tags": val(["a"])})).status_code == 201


async def test_url_with_userinfo_is_rejected(env: Env) -> None:
    t = await env.make_type("Linked", [{"label": "Site", "datatype": "url"}])
    for bad in ("https://user:pw@example.test/", "https://user@example.test/", "https://@x.test/"):
        r = await env.create(t["key"], "U", {"site": val(bad)})
        assert r.status_code == 422, bad
        assert r.json()["errors"][0]["code"] == "invalid_url"
        assert "pw" not in r.text
    assert (
        await env.create(t["key"], "U", {"site": val("https://example.test/a@b")})
    ).status_code == 201


async def test_lifecycle_changes_stamp_updated_by_and_at(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    node = (
        await env.create(
            stake["key"], "Stamp", {"title": val("A"), "budget": val("1")}, who="admin"
        )
    ).json()
    r = await env.patch(
        node["id"], {"properties": {"title": val("B"), "budget": None}}, 1, who="editor"
    )
    assert r.status_code == 200, r.text
    rows = await owner_db.fetch(
        "SELECT pv.lifecycle, pv.created_by, pv.updated_by, pv.updated_at, pv.created_at, pd.key "
        "FROM property_value pv JOIN property_def pd ON pd.workspace_id = pv.workspace_id "
        "AND pd.id = pv.property_def_id WHERE pv.node_id = :n ORDER BY pd.key, pv.lifecycle",
        {"n": uuid.UUID(node["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    changed = [x for x in rows if x["lifecycle"] in ("superseded", "archived")]
    assert {x["lifecycle"] for x in changed} == {"superseded", "archived"}
    for row in changed:
        assert row["created_by"] == env.admin.user_id
        assert row["updated_by"] == env.editor.user_id
        assert row["updated_at"] > row["created_at"]


async def test_lone_surrogates_are_422_not_500(env: Env, stake: dict[str, Any]) -> None:
    import json

    headers = {**env.editor.headers, "Content-Type": "application/json"}
    for body in (
        {"node_type_key": stake["key"], "display_name": "x\ud800y"},
        {
            "node_type_key": stake["key"],
            "display_name": "ok",
            "properties": {"title": val("a\ud800")},
        },
    ):
        raw = json.dumps(body)  # ensure_ascii keeps the surrogate as a \ud800 escape
        r = await env.client.post(f"{env.root}/nodes", content=raw, headers=headers)
        assert r.status_code == 422, r.text
        assert r.json()["errors"][0]["code"] == "invalid_characters"


# ---- CP2 QA gaps ----------------------------------------------------------------------------


async def test_concurrent_patches_same_version_one_wins(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB
) -> None:
    import asyncio

    node = (await env.create(stake["key"], "Race", {"title": val("T")})).json()
    r1, r2 = await asyncio.gather(
        env.patch(node["id"], {"properties": {"budget": val("1"), "title": val("A")}}, 1),
        env.patch(node["id"], {"properties": {"budget": val("2"), "title": val("B")}}, 1),
    )
    codes = sorted([r1.status_code, r2.status_code])
    assert codes == [200, 409], (r1.text, r2.text)
    loser = r1 if r1.status_code == 409 else r2
    winner = r2 if loser is r1 else r1
    assert loser.json()["type"] == "version_conflict"
    assert loser.json()["current_version"] == 2
    assert winner.json()["version"] == 2
    got = (await env.get(node["id"])).json()
    assert got["version"] == 2
    assert got["properties"]["title"] == winner.json()["properties"]["title"]
    rows = await owner_db.fetch(
        "SELECT property_def_id, count(*) AS n FROM property_value "
        "WHERE node_id = :n AND lifecycle = 'active' GROUP BY property_def_id",
        {"n": uuid.UUID(node["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert rows and all(r["n"] == 1 for r in rows)


async def test_non_member_gets_404_on_nodes_routes(
    client: AsyncClient, env: Env, stake: dict[str, Any]
) -> None:
    node = (await env.create(stake["key"], "Private")).json()
    mallory = await create_test_session("mallory@synthetic.test")
    rand = str(uuid.uuid4())

    async def probe(ws: str, node_id: str) -> list[tuple[int, Any]]:
        root = f"/api/v1/workspaces/{ws}"
        h = {**mallory.headers, "If-Match": '"1"'}
        out = (
            await client.get(f"{root}/nodes", headers=mallory.cookies),
            await client.get(f"{root}/nodes/{node_id}", headers=mallory.cookies),
            await client.post(
                f"{root}/nodes",
                json={"node_type_key": stake["key"], "display_name": "X"},
                headers=mallory.headers,
            ),
            await client.patch(f"{root}/nodes/{node_id}", json={"display_name": "X"}, headers=h),
            await client.post(f"{root}/nodes/{node_id}/archive", headers=h),
            await client.post(f"{root}/nodes/{node_id}/restore", headers=h),
        )
        return [(r.status_code, r.json()) for r in out]

    foreign = await probe(env.ws, node["id"])
    missing = await probe(rand, rand)
    assert foreign == missing
    assert all(code == 404 and body["type"] == "not_found" for code, body in foreign)
    assert (await env.get(node["id"])).json() == node  # untouched


async def test_viewer_can_read_nodes(client: AsyncClient, env: Env, stake: dict[str, Any]) -> None:
    node = (await env.create(stake["key"], "Readable")).json()
    viewer = await create_test_session("viewer@synthetic.test")
    r = await env.admin_post(
        "/members", {"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"}
    )
    assert r.status_code == 201
    r = await client.get(f"{env.root}/nodes", headers=viewer.cookies)
    assert r.status_code == 200
    assert [n["id"] for n in r.json()["items"]] == [node["id"]]
    r = await client.get(f"{env.root}/nodes/{node['id']}", headers=viewer.cookies)
    assert r.status_code == 200 and r.json() == node

    # A viewer cannot write, and cannot probe: foreign and missing ids answer identically.
    async def probe(node_id: str) -> list[tuple[int, Any]]:
        h = {**viewer.headers, "If-Match": '"1"'}
        out = (
            await client.patch(
                f"{env.root}/nodes/{node_id}", json={"display_name": "x"}, headers=h
            ),
            await client.post(f"{env.root}/nodes/{node_id}/archive", headers=h),
            await client.post(f"{env.root}/nodes/{node_id}/restore", headers=h),
        )
        return [(r.status_code, r.json()) for r in out]

    other = await create_test_session("other@synthetic.test")
    ws_b = await create_ws(client, other)
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types", json={"label": "Thing"}, headers=other.headers
    )
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/nodes",
        json={"node_type_key": r.json()["key"], "display_name": "Foreign"},
        headers=other.headers,
    )
    foreign, missing = await probe(r.json()["id"]), await probe(str(uuid.uuid4()))
    assert foreign == missing
    assert all(code == 403 and body["type"] == "forbidden_action" for code, body in foreign)
    assert (await probe(node["id"])) == foreign  # same answer for an existing node too


async def _counts(owner_db: OwnerDB, ws: uuid.UUID, node_id: str) -> dict[str, Any]:
    nid = uuid.UUID(node_id)
    values = await owner_db.fetch(
        "SELECT lifecycle, value, version FROM property_value WHERE node_id = :n "
        "ORDER BY lifecycle, value::text",
        {"n": nid},
        workspace_id=ws,
    )
    node = await owner_db.fetch(
        "SELECT version, display_name FROM node WHERE id = :n", {"n": nid}, workspace_id=ws
    )
    audits = await owner_db.fetch(
        "SELECT id FROM audit_event WHERE command = 'graph.update_node'", workspace_id=ws
    )
    return {"values": values, "node": node, "audits": len(audits)}


async def test_update_rolls_back_atomically(
    env: Env, stake: dict[str, Any], owner_db: OwnerDB, monkeypatch: pytest.MonkeyPatch
) -> None:
    ws = uuid.UUID(env.ws)
    node = (await env.create(stake["key"], "Atomic", {"title": val("Old")})).json()
    before = await _counts(owner_db, ws, node["id"])
    assert [v["lifecycle"] for v in before["values"]] == ["active"]

    # One valid changed property (sorted first) plus one invalid one: nothing is applied.
    r = await env.patch(node["id"], {"properties": {"budget": val("1e3"), "title": val("New")}}, 1)
    assert r.status_code == 422
    assert await _counts(owner_db, ws, node["id"]) == before
    got = (await env.get(node["id"])).json()
    assert got["properties"]["title"]["value"] == "Old" and got["version"] == 1

    # Failure after the supersede insert and the node update (audit append fails): rolled back.
    async def boom(*_: Any, **__: Any) -> None:
        raise RuntimeError("forced failure after the handler ran")

    monkeypatch.setattr(bus, "append_audit", boom)
    with pytest.raises(RuntimeError):
        await env.patch(
            node["id"], {"display_name": "Renamed", "properties": {"title": val("New")}}, 1
        )
    monkeypatch.undo()
    assert await _counts(owner_db, ws, node["id"]) == before
    got = (await env.get(node["id"])).json()
    assert got["properties"]["title"]["value"] == "Old"
    assert got["display_name"] == "Atomic" and got["version"] == 1
    # and the node is still writable afterwards (no leaked lock or half-applied state)
    r = await env.patch(node["id"], {"properties": {"title": val("New")}}, 1)
    assert r.status_code == 200 and r.json()["version"] == 2


async def test_stale_if_match_conflicts_for_node_archive_and_restore(
    env: Env, stake: dict[str, Any]
) -> None:
    node = (await env.create(stake["key"], "Stale")).json()
    stale = await env.act(node["id"], "archive", 5)
    assert (stale.status_code, stale.json()["type"]) == (409, "version_conflict")
    assert stale.json()["current_version"] == 1
    assert (await env.act(node["id"], "archive", 1)).status_code == 200
    stale = await env.act(node["id"], "restore", 1)
    assert (stale.status_code, stale.json()["type"]) == (409, "version_conflict")
    assert stale.json()["current_version"] == 2
    assert (await env.get(node["id"])).json()["lifecycle"] == "archived"
    assert (await env.act(node["id"], "restore", 2)).status_code == 200
