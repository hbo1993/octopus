"""Delete a property with all its values, and reorder a type's properties (PO, 2026-12-21)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, forged_context
from tests.test_workspaces import create_ws

SECRET = "Synthetic confidential budget note"


def val(v: Any) -> dict[str, Any]:
    return {"state": "value", "value": v}


class W:
    def __init__(self, client: AsyncClient, admin: SignedInUser, ws: str) -> None:
        self.client, self.admin, self.ws = client, admin, ws
        self.root = f"/api/v1/workspaces/{ws}"

    async def post(self, path: str, body: Any, who: SignedInUser | None = None) -> Any:
        r = await self.client.post(
            f"{self.root}{path}", json=body, headers=(who or self.admin).headers
        )
        assert r.status_code == 201, r.text
        return r.json()

    async def node_type(self, label: str, props: list[dict[str, Any]]) -> dict[str, Any]:
        nt = await self.post("/node-types", {"label": label})
        for p in props:
            await self.post(f"/node-types/{nt['id']}/properties", p)
        return await self.get_type(nt["id"])

    async def get_type(self, type_id: str) -> dict[str, Any]:
        r = await self.client.get(f"{self.root}/node-types", headers=self.admin.cookies)
        return next(t for t in r.json() if t["id"] == type_id)

    async def node(self, type_key: str, name: str, props: dict[str, Any]) -> dict[str, Any]:
        return await self.post(
            "/nodes", {"node_type_key": type_key, "display_name": name, "properties": props}
        )

    async def get_node(self, node_id: str) -> dict[str, Any]:
        r = await self.client.get(f"{self.root}/nodes/{node_id}", headers=self.admin.cookies)
        assert r.status_code == 200, r.text
        return r.json()

    def prop_url(self, nt: dict[str, Any], key: str) -> tuple[str, dict[str, Any]]:
        prop = next(p for p in nt["properties"] if p["key"] == key)
        return f"{self.root}/node-types/{nt['id']}/properties/{prop['id']}", prop

    async def impact(self, nt: dict[str, Any], key: str, who: SignedInUser | None = None) -> Any:
        url, _ = self.prop_url(nt, key)
        return await self.client.get(f"{url}/impact", headers=(who or self.admin).cookies)

    async def delete(
        self,
        nt: dict[str, Any],
        key: str,
        fingerprint: str | None,
        who: SignedInUser | None = None,
        version: int | None = None,
    ) -> Any:
        url, prop = self.prop_url(nt, key)
        body = {} if fingerprint is None else {"confirm_fingerprint": fingerprint}
        v = prop["version"] if version is None else version
        headers = {**(who or self.admin).headers, "If-Match": f'"{v}"'}
        return await self.client.post(f"{url}/delete", json=body, headers=headers)


PROPS: list[dict[str, Any]] = [
    {"label": "Title", "datatype": "short_text"},
    {"label": "Budget", "datatype": "short_text"},
    {"label": "Notes", "datatype": "long_text"},
]


@pytest.fixture
async def w(client: AsyncClient) -> W:
    admin = await create_test_session("admin@synthetic.test")
    return W(client, admin, await create_ws(client, admin))


async def _add_member(w: W, role: str) -> SignedInUser:
    user = await create_test_session(f"{role}@synthetic.test")
    r = await w.client.post(
        f"{w.root}/members",
        json={"email": user.email, "role": role, "reason": "Synthetic setup"},
        headers=w.admin.headers,
    )
    assert r.status_code == 201, r.text
    return user


async def test_admin_deletes_property_and_all_its_values(w: W, owner_db: OwnerDB) -> None:
    nt = await w.node_type("Stakeholder", PROPS)
    a = await w.node(nt["key"], "Synthetic A", {"title": val("Lead"), "budget": val(SECRET)})
    b = await w.node(nt["key"], "Synthetic B", {"budget": val("Small")})
    await w.node(nt["key"], "Synthetic C", {"title": val("Other")})
    # A history row (superseded value) and evidence on the value: both go with the property.
    r = await w.client.patch(
        f"{w.root}/nodes/{a['id']}",
        json={"properties": {"budget": val("Revised")}},
        headers={**w.admin.headers, "If-Match": f'"{a["version"]}"'},
    )
    assert r.status_code == 200, r.text
    value_id = r.json()["properties"]["budget"]["id"]
    ev = await w.post(
        "/evidence",
        {
            "target": {"kind": "property_value", "id": value_id},
            "source_type": "meeting_record",
            "title": "Synthetic meeting",
            "observed_on": "2026-11-20",
        },
    )
    # Another workspace with the same type and key is untouched.
    other = W(w.client, w.admin, await create_ws(w.client, w.admin, "Other WS"))
    ont = await other.node_type("Stakeholder", PROPS)
    kept = await other.node(ont["key"], "Synthetic Z", {"budget": val("Kept")})

    r = await w.impact(nt, "budget")
    assert r.status_code == 200, r.text
    impact = r.json()
    assert impact["entity_count"] == 2
    assert set(impact) == {"node_type_id", "property_id", "entity_count", "fingerprint"}

    r = await w.delete(nt, "budget", impact["fingerprint"])
    assert r.status_code == 200, r.text
    assert r.json()["deleted_value_count"] >= 3  # two active values plus the superseded one

    after = await w.get_type(nt["id"])
    assert [p["key"] for p in after["properties"]] == ["title", "notes"]
    node_a = await w.get_node(a["id"])
    assert "budget" not in node_a["properties"]
    assert node_a["properties"]["title"]["value"] == "Lead"
    assert "budget" not in (await w.get_node(b["id"]))["properties"]
    ws = uuid.UUID(w.ws)
    left = await owner_db.fetch(
        "SELECT count(*) AS n FROM property_value pv JOIN property_def d "
        "ON d.workspace_id = pv.workspace_id AND d.id = pv.property_def_id WHERE d.key = 'budget'",
        workspace_id=ws,
    )
    assert left[0]["n"] == 0
    evidence = await owner_db.fetch(
        "SELECT count(*) AS n FROM evidence WHERE id = :id", {"id": ev["id"]}, ws
    )
    assert evidence[0]["n"] == 0
    assert (await other.get_node(kept["id"]))["properties"]["budget"]["value"] == "Kept"

    audit = await owner_db.fetch(
        "SELECT target_ids, field_keys, to_jsonb(a)::text AS raw FROM audit_event a "
        "WHERE command = 'ontology.delete_property_def'",
        workspace_id=ws,
    )
    assert len(audit) == 1
    assert audit[0]["field_keys"] == ["budget"]
    assert SECRET not in audit[0]["raw"] and "Revised" not in audit[0]["raw"]


async def test_deleting_secondary_label_clears_it(w: W) -> None:
    nt = await w.node_type("Person", PROPS)
    _, title = w.prop_url(nt, "title")
    r = await w.client.patch(
        f"{w.root}/node-types/{nt['id']}",
        json={"secondary_display_property_id": title["id"]},
        headers={**w.admin.headers, "If-Match": f'"{nt["version"]}"'},
    )
    assert r.status_code == 200, r.text
    impact = (await w.impact(nt, "title")).json()
    assert impact["entity_count"] == 0
    r = await w.delete(nt, "title", impact["fingerprint"])
    assert r.status_code == 200, r.text
    after = await w.get_type(nt["id"])
    assert after["secondary_display_property_id"] is None
    assert after["version"] == nt["version"] + 2


async def test_deleting_a_required_property_completes_incomplete_records(w: W) -> None:
    nt = await w.node_type("Person", PROPS)
    node = await w.node(nt["key"], "Synthetic Incomplete", {"budget": val("Some")})
    url, title = w.prop_url(nt, "title")
    r = await w.client.patch(
        url,
        json={"required_for_complete": True},
        headers={**w.admin.headers, "If-Match": f'"{title["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert (await w.get_node(node["id"]))["is_draft"] is True
    nt = await w.get_type(nt["id"])
    impact = (await w.impact(nt, "title")).json()
    r = await w.delete(nt, "title", impact["fingerprint"])
    assert r.status_code == 200, r.text
    assert (await w.get_node(node["id"]))["is_draft"] is False


async def test_delete_needs_a_current_preview_and_version(w: W) -> None:
    nt = await w.node_type("Person", PROPS)
    await w.node(nt["key"], "Synthetic A", {"budget": val("One")})
    impact = (await w.impact(nt, "budget")).json()
    r = await w.delete(nt, "budget", None)
    assert r.status_code == 409 and r.json()["code"] == "preview_required", r.text
    await w.node(nt["key"], "Synthetic B", {"budget": val("Two")})  # changes after the preview
    r = await w.delete(nt, "budget", impact["fingerprint"])
    assert r.status_code == 409 and r.json()["code"] == "preview_stale", r.text
    fresh = (await w.impact(nt, "budget")).json()
    assert fresh["entity_count"] == 2
    r = await w.delete(nt, "budget", fresh["fingerprint"], version=99)
    assert r.status_code == 409 and r.json()["type"] == "version_conflict", r.text
    r = await w.delete(nt, "budget", "0" * 63)
    assert r.status_code == 422, r.text
    assert len((await w.get_type(nt["id"]))["properties"]) == 3


@pytest.mark.parametrize("role", ["viewer", "editor"])
async def test_non_admins_cannot_delete(w: W, role: str) -> None:
    user = await _add_member(w, role)
    nt = await w.node_type("Person", PROPS)
    r = await w.impact(nt, "budget", who=user)
    assert r.status_code == 200  # a count is a read: every member may preview
    r = await w.delete(nt, "budget", r.json()["fingerprint"], who=user)
    assert r.status_code == 403, r.text
    assert len((await w.get_type(nt["id"]))["properties"]) == 3


async def test_foreign_workspace_property_is_not_found(w: W) -> None:
    nt = await w.node_type("Person", PROPS)
    impact = (await w.impact(nt, "budget")).json()
    outsider = await create_test_session("outsider@synthetic.test")
    r = await w.impact(nt, "budget", who=outsider)
    assert r.status_code == 404, r.text
    r = await w.delete(nt, "budget", impact["fingerprint"], who=outsider)
    assert r.status_code == 404, r.text
    # An admin of another workspace naming this property under their own workspace: not found.
    theirs = W(w.client, outsider, await create_ws(w.client, outsider, "Theirs"))
    url, prop = w.prop_url(nt, "budget")
    foreign = url.replace(w.root, theirs.root)
    r = await w.client.get(f"{foreign}/impact", headers=outsider.cookies)
    assert r.status_code == 404, r.text
    r = await w.client.post(
        f"{foreign}/delete",
        json={"confirm_fingerprint": impact["fingerprint"]},
        headers={**outsider.headers, "If-Match": f'"{prop["version"]}"'},
    )
    assert r.status_code == 404, r.text
    assert len((await w.get_type(nt["id"]))["properties"]) == 3


@pytest.mark.parametrize("role", ["viewer", "editor"])
async def test_raw_sql_delete_by_non_admin_is_refused(w: W, owner_db: OwnerDB, role: str) -> None:
    editor = await _add_member(w, role)
    nt = await w.node_type("Person", PROPS)
    await w.node(nt["key"], "Synthetic A", {"budget": val("One")})
    _, prop = w.prop_url(nt, "budget")
    ws = uuid.UUID(w.ws)
    params = {"nt": nt["id"], "id": prop["id"]}
    with pytest.raises(Exception, match="administrator role required"):
        async with forged_context(ws, editor.user_id) as conn:
            await conn.execute(text("SELECT octopus_delete_property_def(:nt, :id)"), params)
    with pytest.raises(Exception, match="permission denied"):
        async with forged_context(ws, w.admin.user_id) as conn:
            await conn.execute(
                text("DELETE FROM property_value WHERE property_def_id = :id"), params
            )
    with pytest.raises(Exception, match="permission denied"):
        async with forged_context(ws, w.admin.user_id) as conn:
            await conn.execute(text("DELETE FROM property_def WHERE id = :id"), params)
    # An admin of another workspace, in their own context, finds nothing to delete.
    other = uuid.UUID(await create_ws(w.client, w.admin, "Other WS"))
    async with forged_context(other, w.admin.user_id) as conn:
        n = (
            await conn.execute(text("SELECT octopus_delete_property_def(:nt, :id)"), params)
        ).scalar_one()
        assert n == -1
    rows = await owner_db.fetch(
        "SELECT count(*) AS n FROM property_value WHERE property_def_id = :id", params, ws
    )
    assert rows[0]["n"] == 1


async def test_admin_reorders_properties(w: W, owner_db: OwnerDB) -> None:
    nt = await w.node_type("Person", PROPS)
    ids = {p["key"]: p["id"] for p in nt["properties"]}
    wanted = [ids["notes"], ids["title"], ids["budget"]]
    r = await w.client.put(
        f"{w.root}/node-types/{nt['id']}/property-order",
        json={"property_ids": wanted, "expected_version": nt["version"]},
        headers=w.admin.headers,
    )
    assert r.status_code == 200, r.text
    assert [p["key"] for p in r.json()["properties"]] == ["notes", "title", "budget"]
    assert [p["display_order"] for p in r.json()["properties"]] == [0, 1, 2]
    after = await w.get_type(nt["id"])
    assert [p["key"] for p in after["properties"]] == ["notes", "title", "budget"]
    assert after["version"] == nt["version"] + 1
    # The node read shows properties in the same order.
    node = await w.node(
        nt["key"], "Synthetic", {"title": val("T"), "budget": val("B"), "notes": val("N")}
    )
    assert list((await w.get_node(node["id"]))["properties"]) == ["notes", "title", "budget"]
    # Stale version, missing or duplicated ids are refused.
    r = await w.client.put(
        f"{w.root}/node-types/{nt['id']}/property-order",
        json={"property_ids": wanted, "expected_version": nt["version"]},
        headers=w.admin.headers,
    )
    assert r.status_code == 409, r.text
    for bad in (wanted[:2], [*wanted[:2], wanted[0]], [*wanted[:2], str(uuid.uuid4())]):
        r = await w.client.put(
            f"{w.root}/node-types/{nt['id']}/property-order",
            json={"property_ids": bad, "expected_version": after["version"]},
            headers=w.admin.headers,
        )
        assert r.status_code == 422 and r.json()["code"] == "invalid_property_order", r.text
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'ontology.reorder_property_defs'",
        workspace_id=uuid.UUID(w.ws),
    )
    assert [a["field_keys"] for a in audit] == [["display_order"]]


async def test_editor_cannot_reorder(w: W) -> None:
    editor = await _add_member(w, "editor")
    nt = await w.node_type("Person", PROPS)
    r = await w.client.put(
        f"{w.root}/node-types/{nt['id']}/property-order",
        json={"property_ids": [p["id"] for p in nt["properties"]][::-1], "expected_version": 1},
        headers=editor.headers,
    )
    assert r.status_code == 403, r.text
