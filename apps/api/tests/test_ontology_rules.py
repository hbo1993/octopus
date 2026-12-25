"""M1.4 ontology rules: node type flags, context types, cardinality, duplicate policy, temporal.

Synthetic data only.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


class Env:
    def __init__(self, client: AsyncClient, admin: SignedInUser, ws: str) -> None:
        self.client, self.admin, self.ws = client, admin, ws
        self.root = f"/api/v1/workspaces/{ws}"

    def hdr(self, version: int | None = None) -> dict[str, str]:
        h = dict(self.admin.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        return h

    async def post(self, path: str, json: Any) -> Any:
        return await self.client.post(self.root + path, json=json, headers=self.hdr())

    async def patch(self, path: str, json: Any, version: int) -> Any:
        return await self.client.patch(self.root + path, json=json, headers=self.hdr(version))

    async def get(self, path: str) -> Any:
        r = await self.client.get(self.root + path, headers=self.admin.cookies)
        assert r.status_code == 200, r.text
        return r.json()

    async def node_type(self, label: str, **extra: Any) -> dict[str, Any]:
        r = await self.post("/node-types", {"label": label, **extra})
        assert r.status_code == 201, r.text
        return r.json()

    async def flag_context(self, nt: dict[str, Any]) -> dict[str, Any]:
        r = await self.patch(f"/node-types/{nt['id']}", {"is_context_capable": True}, nt["version"])
        assert r.status_code == 200, r.text
        return r.json()

    async def rel_type(self, label: str = "Reports To", **extra: Any) -> Any:
        body = {"label": label, "forward_label": "reports to", "inverse_label": "manages", **extra}
        return await self.post("/relationship-types", body)

    async def rel_type_ok(self, label: str = "Reports To", **extra: Any) -> dict[str, Any]:
        r = await self.rel_type(label, **extra)
        assert r.status_code == 201, r.text
        return r.json()

    async def rel_type_by_id(self, type_id: str) -> dict[str, Any]:
        rows = await self.get("/relationship-types?include_archived=true")
        return next(t for t in rows if t["id"] == type_id)


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    return Env(client, admin, await create_ws(client, admin))


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT to_jsonb(a) AS row, field_keys FROM audit_event a WHERE command = :c "
        "ORDER BY occurred_at",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )


def _err(r: Any) -> dict[str, Any]:
    assert r.status_code == 422, r.text
    body = r.json()
    return body


async def test_node_type_flags_round_trip(env: Env, owner_db: OwnerDB) -> None:
    nt = await env.node_type("Project", is_context_capable=True)
    assert nt["is_context_capable"] is True and nt["is_association"] is False
    plain = await env.node_type("Person")
    assert plain["is_context_capable"] is False and plain["is_association"] is False
    listed = {t["key"]: t for t in await env.get("/node-types")}
    assert listed["project"]["is_context_capable"] is True
    assert listed["project"]["is_association"] is False
    r = await env.patch(f"/node-types/{nt['id']}", {"is_association": True}, nt["version"])
    assert r.status_code == 200, r.text
    assert r.json()["is_association"] is True and r.json()["is_context_capable"] is True
    events = await _audit(owner_db, env, "ontology.update_node_type")
    assert [e["field_keys"] for e in events] == [["is_association"]]
    r = await env.patch(f"/node-types/{nt['id']}", {"is_association": None}, r.json()["version"])
    assert r.status_code == 422


async def test_context_types_must_be_context_capable(env: Env) -> None:
    person = await env.node_type("Person")
    project = await env.node_type("Project")
    r = await env.rel_type(context_type_ids=[person["id"]])
    body = _err(r)
    assert body["code"] == "context_type_not_capable"
    assert body["errors"][0]["loc"] == ["body", "context_type_ids", 0]
    assert body["errors"][0]["code"] == "context_type_not_capable"
    await env.flag_context(project)
    r = await env.rel_type(context_type_ids=[project["id"]])
    assert r.status_code == 201, r.text
    assert r.json()["context_types"][0]["key"] == "project"
    # Foreign or missing IDs are not found; an empty list is rejected.
    assert (await env.rel_type("X", context_type_ids=[str(uuid.uuid4())])).status_code == 404
    assert (await env.rel_type("Y", context_type_ids=[])).status_code == 422
    # Adding a non-capable type on update fails at its index.
    rt = r.json()
    r = await env.patch(
        f"/relationship-types/{rt['id']}",
        {"add_context_type_ids": [project["id"], person["id"]]},
        rt["version"],
    )
    body = _err(r)
    assert body["code"] == "context_type_not_capable"
    assert body["errors"][0]["loc"] == ["body", "add_context_type_ids", 1]


async def test_cannot_unflag_context_type_in_use(env: Env) -> None:
    project = await env.flag_context(await env.node_type("Project"))
    reports_to = await env.rel_type_ok(context_type_ids=[project["id"]])
    r = await env.patch(
        f"/node-types/{project['id']}", {"is_context_capable": False}, project["version"]
    )
    body = _err(r)
    assert body["code"] == "context_type_in_use"
    assert body["conflicting_ids"] == [reports_to["id"]]
    listed = {t["key"]: t for t in await env.get("/node-types")}
    assert listed["project"]["is_context_capable"] is True
    assert listed["project"]["version"] == project["version"]


async def test_cardinality_and_scope_validation(env: Env) -> None:
    body = _err(await env.rel_type(cardinality_scope="per_context_node"))
    assert body["code"] == "scope_requires_context"
    assert body["errors"][0]["loc"] == ["body", "cardinality_scope"]
    body = _err(
        await env.rel_type(
            "Peer", forward_label="peers", inverse_label="peers", is_symmetric=True,
            max_per_source=1,
        )
    )  # fmt: skip
    assert body["code"] == "cardinality_not_supported_for_symmetric"
    assert body["errors"][0]["loc"] == ["body", "max_per_source"]
    for bad in (0, 1001):
        r = await env.rel_type(max_per_source=bad)
        assert r.status_code == 422, r.text
        assert r.json()["errors"][0]["loc"] == ["body", "max_per_source"]
        r = await env.rel_type(max_per_target=bad)
        assert r.status_code == 422, r.text
    r = await env.rel_type(duplicate_policy="never")
    assert r.status_code == 422
    ok = await env.rel_type_ok(max_per_source=1000, max_per_target=1)
    assert ok["max_per_source"] == 1000 and ok["max_per_target"] == 1


async def test_rule_edits_loosen_only(env: Env, owner_db: OwnerDB) -> None:
    project = await env.flag_context(await env.node_type("Project"))
    rt = await env.rel_type_ok(
        max_per_source=1, cardinality_scope="global", duplicate_policy="reject_overlapping"
    )
    path = f"/relationship-types/{rt['id']}"
    loosen: list[tuple[dict[str, Any], str]] = [
        ({"max_per_source": 2}, "max_per_source"),
        ({"max_per_source": None}, "max_per_source"),
        ({"cardinality_scope": "per_active_period"}, "cardinality_scope"),
        ({"duplicate_policy": "flag_overlapping"}, "duplicate_policy"),
        ({"duplicate_policy": "allow"}, "duplicate_policy"),
        ({"add_context_type_ids": [project["id"]]}, "context_types"),
    ]
    for patch, _key in loosen:
        r = await env.patch(path, patch, rt["version"])
        assert r.status_code == 200, (patch, r.text)
        rt = r.json()
    assert rt["max_per_source"] is None
    assert rt["cardinality_scope"] == "per_active_period"
    assert rt["duplicate_policy"] == "allow"
    assert [t["key"] for t in rt["context_types"]] == ["project"]
    events = await _audit(owner_db, env, "ontology.update_relationship_type")
    assert [e["field_keys"] for e in events] == [[k] for _, k in loosen]

    for patch in (
        {"max_per_source": 3},
        {"max_per_target": 3},
        {"cardinality_scope": "global"},
        {"duplicate_policy": "reject_overlapping"},
        {"duplicate_policy": "flag_overlapping"},
    ):
        r = await env.patch(path, patch, rt["version"])
        body = _err(r)
        assert body["code"] == "tightening_requires_migration", patch
        field = next(iter(patch))
        assert body["errors"][0]["loc"] == ["body", field]
        assert await env.rel_type_by_id(rt["id"]) == rt
    # per_context_node is reachable once context types exist.
    r = await env.patch(path, {"cardinality_scope": "per_context_node"}, rt["version"])
    assert r.status_code == 200, r.text
    assert r.json()["cardinality_scope"] == "per_context_node"


async def test_scope_per_context_node_on_update_needs_context(env: Env) -> None:
    rt = await env.rel_type_ok()
    body = _err(
        await env.patch(
            f"/relationship-types/{rt['id']}", {"cardinality_scope": "per_context_node"},
            rt["version"],
        )
    )  # fmt: skip
    assert body["code"] == "scope_requires_context"


async def test_is_temporal_set_on_create_only(env: Env) -> None:
    nt = await env.node_type("Contact")  # not the built-in Person, which has its own fields
    r = await env.post(
        f"/node-types/{nt['id']}/properties",
        {"label": "Title", "datatype": "short_text", "is_temporal": True},
    )
    assert r.status_code == 201, r.text
    prop = r.json()
    assert prop["is_temporal"] is True
    r = await env.post(
        f"/node-types/{nt['id']}/properties", {"label": "Email", "datatype": "short_text"}
    )
    assert r.json()["is_temporal"] is False
    r = await env.patch(
        f"/node-types/{nt['id']}/properties/{prop['id']}", {"is_temporal": False}, prop["version"]
    )
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "unknown_field"
    assert r.json()["errors"][0]["loc"] == ["body", "is_temporal"]
    listed = {t["key"]: t for t in await env.get("/node-types")}
    assert {p["key"]: p["is_temporal"] for p in listed["contact"]["properties"]} == {
        "title": True,
        "email": False,
    }


async def test_defaults_for_new_relationship_types(env: Env) -> None:
    rt = await env.rel_type_ok()
    assert rt["duplicate_policy"] == "flag_overlapping"
    assert rt["cardinality_scope"] == "global"
    assert rt["max_per_source"] is None and rt["max_per_target"] is None
    assert rt["context_types"] is None


async def test_rule_fields_audit_keys_only(env: Env, owner_db: OwnerDB) -> None:
    project = await env.flag_context(await env.node_type("Project Synthetic Label"))
    rt = await env.rel_type_ok(
        context_type_ids=[project["id"]],
        max_per_source=7,
        max_per_target=9,
        cardinality_scope="per_context_node",
        duplicate_policy="reject_overlapping",
    )
    r = await env.patch(
        f"/relationship-types/{rt['id']}",
        {"max_per_source": 77, "duplicate_policy": "allow"},
        rt["version"],
    )
    assert r.status_code == 200, r.text
    created = await _audit(owner_db, env, "ontology.create_relationship_type")
    assert set(created[0]["field_keys"]) >= {
        "context_types",
        "max_per_source",
        "max_per_target",
        "cardinality_scope",
        "duplicate_policy",
    }
    updated = await _audit(owner_db, env, "ontology.update_relationship_type")
    assert [e["field_keys"] for e in updated] == [["max_per_source", "duplicate_policy"]]
    for e in created + updated:
        raw = str(e["row"])
        for leak in ("Project Synthetic Label", "project_synthetic_label", project["id"]):
            assert leak not in raw
        # The audit row has no value column: only fixed IDs, keys and actor metadata.
        assert set(e["row"]) == {
            "workspace_id", "id", "occurred_at", "actor_id", "actor_kind", "approver_id",
            "source", "command", "target_ids", "field_keys", "request_id",
        }  # fmt: skip
        assert e["row"]["target_ids"] == [rt["id"]]
    node_events = await _audit(owner_db, env, "ontology.update_node_type")
    assert [e["field_keys"] for e in node_events] == [["is_context_capable"]]


async def test_scope_cannot_move_back_from_per_context_node(env: Env) -> None:
    project = await env.flag_context(await env.node_type("Project"))
    rt = await env.rel_type_ok(
        context_type_ids=[project["id"]], cardinality_scope="per_context_node", max_per_source=1
    )
    for scope in ("per_active_period", "global"):
        body = _err(
            await env.patch(
                f"/relationship-types/{rt['id']}", {"cardinality_scope": scope}, rt["version"]
            )
        )
        assert body["code"] == "tightening_requires_migration"
        assert body["errors"][0]["loc"] == ["body", "cardinality_scope"]
    assert await env.rel_type_by_id(rt["id"]) == rt


async def test_symmetric_type_rejects_a_max_on_update(env: Env) -> None:
    rt = await env.rel_type_ok(
        "Peer", forward_label="peers", inverse_label="peers", is_symmetric=True
    )
    for field in ("max_per_source", "max_per_target"):
        body = _err(await env.patch(f"/relationship-types/{rt['id']}", {field: 2}, rt["version"]))
        assert body["code"] == "cardinality_not_supported_for_symmetric"
        assert body["errors"][0]["loc"] == ["body", field]
    # Clearing (already null) is a no-op, not an error.
    r = await env.patch(f"/relationship-types/{rt['id']}", {"max_per_source": None}, rt["version"])
    assert r.status_code == 200 and r.json()["version"] == rt["version"]
    assert await env.rel_type_by_id(rt["id"]) == rt


async def test_archived_relationship_type_still_blocks_unflag(env: Env) -> None:
    project = await env.flag_context(await env.node_type("Project"))
    rt = await env.rel_type_ok(context_type_ids=[project["id"]])
    r = await env.client.post(
        f"{env.root}/relationship-types/{rt['id']}/archive", headers=env.hdr(rt["version"])
    )
    assert r.status_code == 200, r.text
    body = _err(
        await env.patch(
            f"/node-types/{project['id']}", {"is_context_capable": False}, project["version"]
        )
    )
    assert body["code"] == "context_type_in_use"
    assert body["conflicting_ids"] == [rt["id"]]


async def test_foreign_workspace_context_type_is_not_found(client: AsyncClient, env: Env) -> None:
    mallory = await create_test_session("mallory@synthetic.test")
    other_ws = await create_ws(client, mallory, "Synthetic Other")
    r = await client.post(
        f"/api/v1/workspaces/{other_ws}/node-types",
        json={"label": "Foreign Project", "is_context_capable": True},
        headers=mallory.headers,
    )
    assert r.status_code == 201, r.text
    foreign = r.json()["id"]
    r = await env.rel_type(context_type_ids=[foreign])
    assert r.status_code == 404 and r.json()["type"] == "not_found"
    rt = await env.rel_type_ok("Leads")
    r = await env.patch(
        f"/relationship-types/{rt['id']}", {"add_context_type_ids": [foreign]}, rt["version"]
    )
    assert r.status_code == 404 and r.json()["type"] == "not_found"
    assert await env.rel_type_by_id(rt["id"]) == rt


@pytest.mark.parametrize("role", ["editor", "viewer"])
async def test_non_admins_cannot_set_rule_fields(client: AsyncClient, env: Env, role: str) -> None:
    member = await create_test_session(f"{role}@synthetic.test")
    r = await client.post(
        f"{env.root}/members",
        json={"email": member.email, "role": role, "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    project = await env.flag_context(await env.node_type("Project"))
    rt = await env.rel_type_ok(context_type_ids=[project["id"]], max_per_source=1)

    def hdr(version: int | None = None) -> dict[str, str]:
        h = dict(member.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        return h

    attempts = [
        client.post(
            f"{env.root}/node-types",
            json={"label": "Assignment", "is_association": True, "is_context_capable": True},
            headers=hdr(),
        ),
        client.patch(
            f"{env.root}/node-types/{project['id']}",
            json={"is_context_capable": False},
            headers=hdr(project["version"]),
        ),
        client.post(
            f"{env.root}/node-types/{project['id']}/properties",
            json={"label": "Phase", "datatype": "short_text", "is_temporal": True},
            headers=hdr(),
        ),
        client.post(
            f"{env.root}/relationship-types",
            json={
                "label": "Leads",
                "forward_label": "leads",
                "inverse_label": "led by",
                "context_type_ids": [project["id"]],
                "max_per_source": 1,
                "cardinality_scope": "per_context_node",
                "duplicate_policy": "reject_overlapping",
            },
            headers=hdr(),
        ),
        client.patch(
            f"{env.root}/relationship-types/{rt['id']}",
            json={"max_per_source": None, "duplicate_policy": "allow"},
            headers=hdr(rt["version"]),
        ),
    ]
    for attempt in attempts:
        r = await attempt
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
    assert await env.rel_type_by_id(rt["id"]) == rt
    listed = {t["key"]: t for t in await env.get("/node-types")}
    # Event, Milestone and Person are built in.
    assert set(listed) == {"project", "event", "milestone", "person"}
    assert listed["project"]["is_context_capable"] is True
    assert listed["project"]["properties"] == []
