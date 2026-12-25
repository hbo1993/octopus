"""The built-in Person type, the built-in Company category and the text_list datatype
(product owner, 2026-12-25). Synthetic names only."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import builtin_person
from tests.test_workspaces import create_ws


class Env:
    def __init__(self, client: AsyncClient, admin: SignedInUser, ws: str) -> None:
        self.client, self.admin = client, admin
        self.root = f"/api/v1/workspaces/{ws}"

    async def person(self) -> dict[str, Any]:
        return await builtin_person(self.client, self.root, self.admin)

    async def patch_type(self, node_type: dict[str, Any], body: dict[str, Any]) -> Any:
        return await self.client.patch(
            f"{self.root}/node-types/{node_type['id']}",
            json=body,
            headers={**self.admin.headers, "If-Match": f'"{node_type["version"]}"'},
        )

    async def new_type(self, body: dict[str, Any]) -> Any:
        return await self.client.post(
            f"{self.root}/node-types", json=body, headers=self.admin.headers
        )

    async def node(self, name: str, properties: dict[str, Any]) -> Any:
        return await self.client.post(
            f"{self.root}/nodes",
            json={"node_type_key": "person", "display_name": name, "properties": properties},
            headers=self.admin.headers,
        )

    async def company(self) -> dict[str, Any]:
        r = await self.client.get(f"{self.root}/group-categories", headers=self.admin.cookies)
        assert r.status_code == 200, r.text
        company: dict[str, Any] = next(c for c in r.json() if c["built_in"] == "company")
        return company

    async def patch_category(self, category: dict[str, Any], body: dict[str, Any]) -> Any:
        return await self.client.patch(
            f"{self.root}/group-categories/{category['id']}",
            json=body,
            headers={**self.admin.headers, "If-Match": f'"{category["version"]}"'},
        )


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("person-admin@synthetic.test")
    return Env(client, admin, await create_ws(client, admin))


def _val(value: Any) -> dict[str, Any]:
    return {"state": "value", "value": value}


async def test_new_workspace_has_the_built_in_person(env: Env) -> None:
    person = await env.person()
    assert (person["key"], person["label"], person["icon"]) == ("person", "Person", "user")
    assert person["has_power_interest"] is True and person["has_notes"] is True
    fields = {p["key"]: p for p in person["properties"]}
    assert {k: p["datatype"] for k, p in fields.items()} == {
        "title": "short_text",
        "responsibilities": "text_list",
        "start_date": "date",
        "profile": "long_text",
    }
    assert fields["title"]["label"] == "Title"
    assert person["secondary_display_property_id"] == fields["title"]["id"]


@pytest.mark.parametrize("flag", ["has_power_interest", "has_notes"])
async def test_person_flags_are_locked(env: Env, flag: str) -> None:
    person = await env.person()
    r = await env.patch_type(person, {flag: False})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "person_flag_locked"
    assert (await env.person())[flag] is True


async def test_one_person_type_per_workspace(env: Env) -> None:
    r = await env.new_type({"label": "Contact", "is_person": True})
    assert r.status_code == 422 and r.json()["code"] == "built_in_type_exists", r.text
    other = await env.new_type({"label": "Contact"})
    assert other.status_code == 201, other.text
    r = await env.patch_type(other.json(), {"is_person": True})
    assert r.status_code == 422 and r.json()["code"] == "built_in_type_exists", r.text


@pytest.mark.parametrize("title_key", ["role", "job_title"])
async def test_an_ordinary_type_becomes_the_person_type(env: Env, title_key: str) -> None:
    # Free the slot: the built-in Person is archived, so another type can take its place.
    person = await env.person()
    archived = await env.client.post(
        f"{env.root}/node-types/{person['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{person["version"]}"'},
    )
    assert archived.status_code == 200, archived.text
    contact = (await env.new_type({"label": "Contact"})).json()
    assert contact["has_power_interest"] is False and contact["has_notes"] is False
    prop = await env.client.post(
        f"{env.root}/node-types/{contact['id']}/properties",
        json={"key": title_key, "label": "Job role", "datatype": "short_text"},
        headers=env.admin.headers,
    )
    assert prop.status_code == 201, prop.text
    current = next(
        t
        for t in (await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
        if t["id"] == contact["id"]
    )

    r = await env.patch_type(current, {"is_person": True})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["is_person"] is True
    assert out["has_power_interest"] is True and out["has_notes"] is True
    keys = [p["key"] for p in out["properties"]]
    # The existing short-text field is reused as the Title: no extra title field.
    assert sorted(keys) == sorted([title_key, "responsibilities", "start_date", "profile"])
    assert out["secondary_display_property_id"] == prop.json()["id"]
    locked = await env.patch_type(out, {"has_notes": False})
    assert locked.status_code == 422 and locked.json()["code"] == "person_flag_locked"


async def test_company_is_built_in_and_keeps_the_person_type(env: Env) -> None:
    person = await env.person()
    company = await env.company()
    assert company["name"] == "Company" and company["node_type_ids"] == [person["id"]]

    renamed = await env.patch_category(company, {"name": "Employer"})
    assert renamed.status_code == 422 and renamed.json()["code"] == "built_in_category", (
        renamed.text
    )
    assert (await env.company())["name"] == "Company"

    other = (await env.new_type({"label": "Organisation"})).json()
    updated = await env.patch_category(company, {"node_type_ids": [other["id"]]})
    assert updated.status_code == 200, updated.text
    assert set(updated.json()["node_type_ids"]) == {person["id"], other["id"]}
    emptied = await env.patch_category(updated.json(), {"node_type_ids": []})
    assert emptied.status_code == 200, emptied.text
    assert emptied.json()["node_type_ids"] == [person["id"]]


@pytest.mark.parametrize(
    "value",
    [
        [],
        ["Budget owner", 3],
        [f"Item {i}" for i in range(51)],
        ["x" * 501],
        "Budget owner",
    ],
    ids=["empty", "non_string", "too_many", "too_long", "not_a_list"],
)
async def test_text_list_rejects_invalid_values(env: Env, value: Any) -> None:
    r = await env.node("Demo Person", {"responsibilities": _val(value)})
    assert r.status_code == 422, r.text
    assert "responsibilities" in r.json()["errors"][0]["loc"], r.text


async def test_text_list_round_trips(env: Env) -> None:
    items = ["Owns the data platform budget", "Chairs the steering committee", "x" * 500]
    r = await env.node("Demo Person", {"responsibilities": _val(items)})
    assert r.status_code == 201, r.text
    assert r.json()["properties"]["responsibilities"]["value"] == items
    got = await env.client.get(f"{env.root}/nodes/{r.json()['id']}", headers=env.admin.cookies)
    assert got.status_code == 200
    assert got.json()["properties"]["responsibilities"]["value"] == items
    fifty = await env.node("Demo Other", {"responsibilities": _val([f"R {i}" for i in range(50)])})
    assert fifty.status_code == 201, fifty.text


async def test_another_workspaces_person_type_is_not_found(client: AsyncClient, env: Env) -> None:
    other_admin = await create_test_session("person-other@synthetic.test")
    other = Env(client, other_admin, await create_ws(client, other_admin, "Synthetic other"))
    foreign = await other.person()
    mine = await env.person()
    assert foreign["id"] != mine["id"]

    as_mine = {**foreign}
    patched = await env.patch_type(as_mine, {"label": "Renamed"})
    missing = await env.patch_type({"id": str(uuid.uuid4()), "version": 1}, {"label": "Renamed"})
    assert patched.status_code == missing.status_code == 404
    assert patched.json() == missing.json()
    added = await client.post(
        f"{env.root}/node-types/{foreign['id']}/properties",
        json={"label": "Extra", "datatype": "short_text"},
        headers=env.admin.headers,
    )
    assert added.status_code == 404
    company = await env.company()
    refused = await env.patch_category(company, {"node_type_ids": [foreign["id"]]})
    assert refused.status_code == 422 and refused.json()["code"] == "unknown_node_type"
    assert (await other.person())["label"] == "Person"
