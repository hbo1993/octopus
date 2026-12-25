from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, builtin_person
from tests.test_workspaces import create_ws


class Env:
    def __init__(self, client: AsyncClient, admin: SignedInUser, ws: str) -> None:
        self.client, self.admin, self.ws = client, admin, ws
        self.root = f"/api/v1/workspaces/{ws}"
        self.base = f"{self.root}/relationship-types"

    def hdr(self, version: int | None = None) -> dict[str, str]:
        h = dict(self.admin.headers)
        if version is not None:
            h["If-Match"] = f'"{version}"'
        return h

    async def post(self, path: str, json: Any = None, version: int | None = None) -> Any:
        return await self.client.post(self.base + path, json=json, headers=self.hdr(version))

    async def patch(self, path: str, json: Any, version: int | None = None) -> Any:
        return await self.client.patch(self.base + path, json=json, headers=self.hdr(version))

    async def node_type(self, label: str) -> dict[str, Any]:
        r = await self.client.post(
            f"{self.root}/node-types", json={"label": label}, headers=self.admin.headers
        )
        assert r.status_code == 201, r.text
        return r.json()

    async def create(self, label: str = "Reports To", **extra: Any) -> dict[str, Any]:
        body = {"label": label, "forward_label": "reports to", "inverse_label": "manages", **extra}
        r = await self.post("", body)
        assert r.status_code == 201, r.text
        return r.json()


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    return Env(client, admin, await create_ws(client, admin))


async def revision(owner_db: OwnerDB, ws: str) -> int:
    rows = await owner_db.fetch(
        "SELECT ontology_revision FROM workspace WHERE id = :ws",
        {"ws": uuid.UUID(ws)},
        workspace_id=uuid.UUID(ws),
    )
    return int(rows[0]["ontology_revision"])


async def test_admin_creates_relationship_type_with_derived_key(env: Env) -> None:
    person = await builtin_person(env.client, env.root, env.admin)  # key "person"
    org = await env.node_type("Org")
    first = await env.create(
        "Reports To", source_type_ids=[person["id"], person["id"]], target_type_ids=[org["id"]]
    )
    second = await env.create("Reports To")
    assert first["key"] == "reports_to"
    assert second["key"] == "reports_to_2"
    assert first["version"] == 1
    assert first["forward_label"] == "reports to"
    assert first["inverse_label"] == "manages"
    assert first["is_symmetric"] is False
    assert first["allow_self_loop"] is False
    assert [t["id"] for t in first["source_types"]] == [person["id"]]  # de-duplicated
    assert first["source_types"][0]["key"] == "person"
    assert [t["id"] for t in first["target_types"]] == [org["id"]]
    assert second["source_types"] is None and second["target_types"] is None
    r = await env.client.get(env.base, headers=env.admin.cookies)
    assert r.status_code == 200 and len(r.json()) == 2
    # Omitted inverse label: required for non-symmetric, defaults to forward for symmetric.
    r = await env.post("", {"label": "Other", "forward_label": "relates to"})
    assert r.status_code == 422
    assert r.json()["errors"][0]["loc"] == ["body", "inverse_label"]
    r = await env.post("", {"label": "Other", "forward_label": "relates to", "is_symmetric": True})
    assert r.status_code == 201 and r.json()["inverse_label"] == "relates to"


async def test_symmetric_requires_equal_labels_and_endpoints(env: Env) -> None:
    a = await env.node_type("A")
    b = await env.node_type("B")
    base = {"label": "Peer", "forward_label": "peers with", "is_symmetric": True}
    bad = [
        {**base, "inverse_label": "other"},
        {**base, "source_type_ids": [a["id"]], "target_type_ids": [b["id"]]},
        {**base, "source_type_ids": [a["id"]]},
        {**base, "target_type_ids": [a["id"]]},
    ]
    for body in bad:
        r = await env.post("", body)
        assert r.status_code == 422, body
    ok = await env.post("", {**base, "source_type_ids": [a["id"], b["id"]],
                             "target_type_ids": [b["id"], a["id"]]})  # fmt: skip
    assert ok.status_code == 201, ok.text
    out = ok.json()
    assert out["inverse_label"] == "peers with"
    assert out["source_types"] == out["target_types"]
    # Updates keep symmetric types consistent.
    c = await env.node_type("C")
    r = await env.patch(f"/{out['id']}", {"add_source_type_ids": [c["id"]]}, out["version"])
    assert r.status_code == 422
    r = await env.patch(f"/{out['id']}", {"inverse_label": "x"}, out["version"])
    assert r.status_code == 422
    r = await env.patch(
        f"/{out['id']}",
        {"add_source_type_ids": [c["id"]], "add_target_type_ids": [c["id"]],
         "forward_label": "teams with"},
        out["version"],
    )  # fmt: skip
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["forward_label"] == new["inverse_label"] == "teams with"
    assert new["source_types"] == new["target_types"] and len(new["source_types"]) == 3
    r = await env.patch(f"/{out['id']}", {"source_any": True}, new["version"])
    assert r.status_code == 422
    r = await env.patch(f"/{out['id']}", {"source_any": True, "target_any": True}, new["version"])
    assert r.status_code == 200 and r.json()["source_types"] is None


async def test_endpoint_ids_must_be_workspace_node_types(client: AsyncClient, env: Env) -> None:
    mallory = await create_test_session("mallory@synthetic.test")
    other_ws = await create_ws(client, mallory, "Other WS")
    r = await client.post(
        f"/api/v1/workspaces/{other_ws}/node-types",
        json={"label": "Foreign"},
        headers=mallory.headers,
    )
    foreign_id = r.json()["id"]
    body = {"label": "X", "forward_label": "x", "inverse_label": "i"}
    foreign = await env.post("", {**body, "source_type_ids": [foreign_id]})
    missing = await env.post("", {**body, "source_type_ids": [str(uuid.uuid4())]})
    assert foreign.status_code == 404
    assert (foreign.status_code, foreign.json()) == (missing.status_code, missing.json())
    foreign_t = await env.post("", {**body, "target_type_ids": [foreign_id]})
    assert foreign_t.status_code == 404
    nt = await env.node_type("Gone")
    r = await env.client.post(
        f"{env.root}/node-types/{nt['id']}/archive", headers=env.hdr(nt["version"])
    )
    assert r.status_code == 200
    r = await env.post("", {**body, "source_type_ids": [nt["id"]]})
    assert r.status_code == 422 and r.json()["code"] == "node_type_archived"
    # Update paths validate too.
    rt = await env.create()
    r = await env.patch(f"/{rt['id']}", {"add_source_type_ids": [foreign_id]}, rt["version"])
    assert r.status_code == 404
    other = await env.create("Scoped", source_type_ids=[(await env.node_type("S"))["id"]])
    r = await env.patch(f"/{other['id']}", {"add_target_type_ids": [nt["id"]]}, other["version"])
    assert r.status_code == 422 and r.json()["code"] == "node_type_archived"
    assert len(r.text) < 400 and nt["id"] not in r.text


async def test_update_only_loosens_endpoints(env: Env) -> None:
    a = await env.node_type("A")
    b = await env.node_type("B")
    rt = await env.create(source_type_ids=[a["id"]], target_type_ids=[a["id"]])
    v = rt["version"]
    # No way to narrow, toggle symmetry or rewrite endpoints wholesale.
    for body in (
        {"source_type_ids": [b["id"]]},
        {"is_symmetric": True},
        {"allow_self_loop": True},
        {"key": "zzz"},
        {},
    ):
        r = await env.patch(f"/{rt['id']}", body, v)
        assert r.status_code == 422, body
    # Adding to an "any" endpoint would narrow it.
    anyt = await env.create("Any")
    r = await env.patch(f"/{anyt['id']}", {"add_source_type_ids": [a["id"]]}, anyt["version"])
    assert r.status_code == 422
    r = await env.patch(f"/{rt['id']}", {"add_source_type_ids": [b["id"]], "source_any": True}, v)
    assert r.status_code == 422
    # Loosening works: add (de-duplicated, idempotent for existing) then open to any.
    r = await env.patch(f"/{rt['id']}", {"add_source_type_ids": [b["id"], a["id"], b["id"]]}, v)
    assert r.status_code == 200, r.text
    assert [t["id"] for t in r.json()["source_types"]] == [a["id"], b["id"]]
    assert [t["id"] for t in r.json()["target_types"]] == [a["id"]]
    r = await env.patch(f"/{rt['id']}", {"target_any": True, "label": "New"}, v + 1)
    assert r.status_code == 200
    assert r.json()["target_types"] is None and r.json()["label"] == "New"
    assert r.json()["key"] == "reports_to"
    r = await env.patch(f"/{rt['id']}", {"description": "d", "color": "#fff"}, v + 2)
    r = await env.patch(f"/{rt['id']}", {"description": None, "color": None}, v + 3)
    assert r.json()["description"] is None and r.json()["color"] is None


async def test_editor_cannot_change_relationship_types(client: AsyncClient, env: Env) -> None:
    ed = await create_test_session("editor@synthetic.test")
    r = await client.post(
        f"{env.root}/members",
        json={"email": ed.email, "role": "editor", "reason": "Synthetic"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201
    rt = await env.create()
    r = await client.post(
        env.base,
        json={"label": "Nope", "forward_label": "n", "inverse_label": "i"},
        headers=ed.headers,
    )
    assert (r.status_code, r.json()["type"]) == (403, "forbidden_action")
    hdr = {**ed.headers, "If-Match": '"1"'}
    for r in (
        await client.patch(f"{env.base}/{rt['id']}", json={"label": "x"}, headers=hdr),
        await client.post(f"{env.base}/{rt['id']}/archive", headers=hdr),
        await client.post(f"{env.base}/{rt['id']}/restore", headers=hdr),
    ):
        assert r.status_code == 403
    assert (await client.get(env.base, headers=ed.cookies)).status_code == 200


async def test_stale_if_match_conflicts(env: Env) -> None:
    rt = await env.create()
    r = await env.patch(f"/{rt['id']}", {"label": "B"}, 1)
    assert r.status_code == 200 and r.json()["version"] == 2
    r = await env.patch(f"/{rt['id']}", {"label": "C"}, 1)
    assert (r.status_code, r.json()["type"], r.json()["current_version"]) == (
        409,
        "version_conflict",
        2,
    )
    assert (await env.post(f"/{rt['id']}/archive", version=1)).status_code == 409
    r = await env.post(f"/{rt['id']}/archive", version=2)
    assert r.status_code == 200 and r.json()["archived_at"] is not None
    assert (await env.post(f"/{rt['id']}/archive", version=3)).status_code == 422
    assert (await env.post(f"/{rt['id']}/restore", version=2)).status_code == 409
    r = await env.post(f"/{rt['id']}/restore", version=3)
    assert r.status_code == 200 and r.json()["archived_at"] is None
    assert (await env.post(f"/{rt['id']}/restore", version=4)).status_code == 422
    assert (await env.patch(f"/{rt['id']}", {"label": "x"})).status_code == 422  # no If-Match


async def test_archived_hidden_by_default(env: Env) -> None:
    rt = await env.create()
    await env.post(f"/{rt['id']}/archive", version=1)
    r = await env.client.get(env.base, headers=env.admin.cookies)
    assert r.json() == []
    r = await env.client.get(env.base, params={"include_archived": True}, headers=env.admin.cookies)
    assert [x["id"] for x in r.json()] == [rt["id"]]


async def test_ontology_revision_bumps(env: Env, owner_db: OwnerDB) -> None:
    seen = [await revision(owner_db, env.ws)]

    async def step(r: Any) -> Any:
        assert r.status_code in (200, 201), r.text
        seen.append(await revision(owner_db, env.ws))
        return r.json()

    rt = await step(await env.post("", {"label": "T", "forward_label": "t", "inverse_label": "i"}))
    rt = await step(await env.patch(f"/{rt['id']}", {"label": "T2"}, rt["version"]))
    rt = await step(await env.post(f"/{rt['id']}/archive", version=rt["version"]))
    await step(await env.post(f"/{rt['id']}/restore", version=rt["version"]))
    assert seen == sorted(set(seen)) and len(seen) == 5
    before = seen[-1]
    assert (await env.patch(f"/{rt['id']}", {"label": "X"}, 1)).status_code == 409
    assert (
        await env.post("", {"label": "X", "forward_label": "x", "key": "BAD"})
    ).status_code == 422
    assert await revision(owner_db, env.ws) == before


async def test_audit_keys_only(env: Env, owner_db: OwnerDB) -> None:
    nt = await env.node_type("Zebra Node")
    rt = await env.create(
        "Zebra Secret Label",
        description="Zebra Secret Description",
        source_type_ids=[nt["id"]],
        target_type_ids=[nt["id"]],
    )
    await env.patch(f"/{rt['id']}", {"forward_label": "Zebra fwd", "target_any": True}, 1)
    await env.post(f"/{rt['id']}/archive", version=2)
    events = await owner_db.fetch(
        "SELECT command, target_ids, field_keys FROM audit_event "
        "WHERE command LIKE 'ontology.%relationship_type' ORDER BY occurred_at",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [e["command"] for e in events] == [
        "ontology.create_relationship_type",
        "ontology.update_relationship_type",
        "ontology.archive_relationship_type",
    ]
    allowed = {
        "key", "label", "description", "color", "forward_label", "inverse_label", "is_symmetric",
        "source_types", "target_types", "allow_self_loop", "archived_at",
    }  # fmt: skip
    for e in events:
        assert set(e["field_keys"]) <= allowed
        assert "Zebra" not in str(e)
        assert e["target_ids"] == [uuid.UUID(rt["id"])]
    assert set(events[1]["field_keys"]) == {"forward_label", "target_types"}


async def test_limit_100_types(env: Env) -> None:
    for i in range(100):
        r = await env.post("", {"label": f"R {i}", "forward_label": "r", "inverse_label": "i"})
        assert r.status_code == 201, (i, r.text)
    r = await env.post("", {"label": "One too many", "forward_label": "r", "inverse_label": "i"})
    assert r.status_code == 422


@pytest.mark.parametrize(
    "extra",
    [
        {"label": "x\u0000y"},
        {"forward_label": "a\nb"},
        {"key": "Bad"},
        {"source_type_ids": [str(uuid.uuid4())] * 101},
        {"unknown": 1},
        {"label": ""},
    ],
)
async def test_invalid_input_rejected(env: Env, extra: dict[str, Any]) -> None:
    body = {"label": "L", "forward_label": "f", **extra}
    r = await env.post("", body)
    assert r.status_code == 422
    assert "Bad" not in r.text


async def test_duplicate_explicit_key_rejected(env: Env) -> None:
    await env.create(key="dup")
    r = await env.post("", {"label": "L", "forward_label": "f", "key": "dup"})
    assert r.status_code == 422


async def test_foreign_ids_not_found(client: AsyncClient, env: Env) -> None:
    rt = await env.create()
    mallory = await create_test_session("mallory@synthetic.test")
    other_ws = await create_ws(client, mallory, "Other WS")
    base = f"/api/v1/workspaces/{other_ws}/relationship-types"
    hdr = {**mallory.headers, "If-Match": '"1"'}

    async def probe(type_id: str) -> list[tuple[int, Any]]:
        out = (
            await client.patch(f"{base}/{type_id}", json={"label": "x"}, headers=hdr),
            await client.post(f"{base}/{type_id}/archive", headers=hdr),
            await client.post(f"{base}/{type_id}/restore", headers=hdr),
        )
        return [(r.status_code, r.json()) for r in out]

    foreign = await probe(rt["id"])
    missing = await probe(str(uuid.uuid4()))
    assert foreign == missing
    assert all(
        got == (404, {"type": "not_found", "title": "Not found", "status": 404}) for got in foreign
    )
    mine = env.base
    for r in (
        await client.get(mine, headers=mallory.cookies),
        await client.post(
            mine,
            json={"label": "x", "forward_label": "x", "inverse_label": "i"},
            headers=mallory.headers,
        ),
        await client.patch(f"{mine}/{rt['id']}", json={"label": "x"}, headers=hdr),
    ):
        assert r.status_code == 404
    assert (await client.get(base, headers=mallory.cookies)).json() == []


async def test_writes_require_csrf_and_auth(client: AsyncClient, env: Env) -> None:
    body = {"label": "x", "forward_label": "x", "inverse_label": "i"}
    assert (await client.post(env.base, json=body, headers=env.admin.cookies)).status_code in (
        401,
        403,
    )
    assert (await client.get(env.base)).status_code == 401


async def test_empty_endpoint_lists_rejected(env: Env) -> None:
    body = {"label": "E", "forward_label": "e", "inverse_label": "i"}
    for field in ("source_type_ids", "target_type_ids"):
        r = await env.post("", {**body, field: []})
        assert r.status_code == 422 and r.json()["type"] == "validation_failed"
    # An update that asks for nothing is rejected; it never produces an empty endpoint.
    rt = await env.create(source_type_ids=[(await env.node_type("A"))["id"]])
    r = await env.patch(f"/{rt['id']}", {"add_source_type_ids": []}, rt["version"])
    assert r.status_code == 422


def test_command_models_bound_id_lists() -> None:
    from pydantic import ValidationError

    from octopus.modules.ontology.commands import CreateRelationshipType, UpdateRelationshipType

    many = [uuid.uuid4() for _ in range(101)]
    base: dict[str, Any] = {"label": "L", "forward_label": "f", "inverse_label": "i"}
    for field in ("source_type_ids", "target_type_ids"):
        for bad in (many, []):
            with pytest.raises(ValidationError):
                CreateRelationshipType.model_validate({**base, field: bad})
        CreateRelationshipType.model_validate({**base, field: many[:100]})
    for field in ("add_source_type_ids", "add_target_type_ids"):
        with pytest.raises(ValidationError):
            UpdateRelationshipType.model_validate(
                {"relationship_type_id": uuid.uuid4(), "expected_version": 1, field: many}
            )


async def test_command_requires_inverse_for_non_symmetric(env: Env) -> None:
    from octopus.modules.commands.bus import WorkspaceContext, dispatch
    from octopus.modules.ontology.commands import (
        CreateRelationshipType,
        handle_create_relationship_type,
    )
    from octopus.platform.errors import ValidationFailed

    ws = uuid.UUID(env.ws)
    ctx = WorkspaceContext(workspace_id=ws, user_id=env.admin.user_id, role=None, request_id="r")
    with pytest.raises(ValidationFailed):
        await dispatch(
            ctx,
            CreateRelationshipType(label="L", forward_label="f"),
            handle_create_relationship_type,
        )


async def test_noop_update_changes_nothing(env: Env, owner_db: OwnerDB) -> None:
    a = await env.node_type("A")
    rt = await env.create(source_type_ids=[a["id"]], target_type_ids=[a["id"]])
    anyt = await env.create("Any")
    before = await revision(owner_db, env.ws)

    async def audits() -> int:
        rows = await owner_db.fetch(
            "SELECT count(*) AS n FROM audit_event "
            "WHERE command = 'ontology.update_relationship_type'",
            workspace_id=uuid.UUID(env.ws),
        )
        return int(rows[0]["n"])

    for rid, body, current in (
        (rt["id"], {"add_source_type_ids": [a["id"]]}, rt),
        (rt["id"], {"label": rt["label"], "forward_label": rt["forward_label"]}, rt),
        (anyt["id"], {"source_any": True}, anyt),
    ):
        r = await env.patch(f"/{rid}", body, current["version"])
        assert r.status_code == 200, r.text
        assert r.json() == current
    assert await audits() == 0
    # Bump-first is the serialisation lock: each no-op still bumps the revision exactly once.
    assert await revision(owner_db, env.ws) == before + 3
    # A real change alongside an unchanged one lists only the changed field.
    r = await env.patch(
        f"/{rt['id']}", {"label": rt["label"], "forward_label": "new fwd"}, rt["version"]
    )
    assert r.json()["version"] == rt["version"] + 1
    rows = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'ontology.update_relationship_type'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [r["field_keys"] for r in rows] == [["forward_label"]]
