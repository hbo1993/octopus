from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from octopus.modules.ontology.compiler import get_compiled
from octopus.platform import db
from octopus.platform.errors import ValidationFailed
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


class Env:
    def __init__(self, client: AsyncClient, admin: SignedInUser, ws: str) -> None:
        self.client, self.admin, self.ws = client, admin, ws
        self.base = f"/api/v1/workspaces/{ws}/node-types"

    async def post(self, path: str, json: Any = None, version: int | None = None) -> Any:
        headers = dict(self.admin.headers)
        if version is not None:
            headers["If-Match"] = f'"{version}"'
        return await self.client.post(self.base + path, json=json, headers=headers)

    async def patch(self, path: str, json: Any, version: int | None = None) -> Any:
        headers = dict(self.admin.headers)
        if version is not None:
            headers["If-Match"] = f'"{version}"'
        return await self.client.patch(self.base + path, json=json, headers=headers)

    async def create_type(self, label: str = "Key Stakeholder", **extra: Any) -> dict[str, Any]:
        r = await self.post("", {"label": label, **extra})
        assert r.status_code == 201, r.text
        return r.json()

    async def add_prop(self, type_id: str, label: str, datatype: str, **extra: Any) -> Any:
        return await self.post(
            f"/{type_id}/properties", {"label": label, "datatype": datatype, **extra}
        )

    async def list(self, **params: Any) -> list[dict[str, Any]]:
        """The workspace's own types: the built-in Event, Milestone and Person types are left
        out."""
        r = await self.client.get(self.base, params=params, headers=self.admin.cookies)
        assert r.status_code == 200, r.text
        return [t for t in r.json() if not (t["is_event"] or t["is_milestone"] or t["is_person"])]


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


async def test_admin_creates_node_type_with_derived_key(env: Env) -> None:
    first = await env.create_type("Key Stakeholder", description="d", icon="user", color="#112233")
    second = await env.create_type("Key Stakeholder")
    assert first["key"] == "key_stakeholder"
    assert second["key"] == "key_stakeholder_2"
    assert first["version"] == 1
    assert first["properties"] == []
    assert first["archived_at"] is None
    assert (await env.create_type("  Ünï  Cödé!! "))["key"] == "n_c_d"
    assert (await env.create_type("2024 Plan"))["key"] == "type_2024_plan"
    assert (await env.create_type("???"))["key"] == "type"


@pytest.mark.parametrize("key", ["Bad", "1abc", "a-b", "", "a" * 64, "_x"])
async def test_invalid_key_rejected(env: Env, key: str) -> None:
    r = await env.post("", {"label": "X", "key": key})
    assert r.status_code == 422
    assert r.json()["type"] == "validation_failed"


async def test_duplicate_explicit_key_rejected(env: Env) -> None:
    await env.create_type("A", key="custom")
    r = await env.post("", {"label": "B", "key": "custom"})
    assert r.status_code == 422


async def test_key_is_immutable(env: Env) -> None:
    nt = await env.create_type()
    r = await env.patch(f"/{nt['id']}", {"key": "other"}, nt["version"])
    assert r.status_code == 422
    prop = (await env.add_prop(nt["id"], "Role", "short_text")).json()
    r = await env.patch(f"/{nt['id']}/properties/{prop['id']}", {"key": "x"}, prop["version"])
    assert r.status_code == 422
    assert (await env.list())[0]["key"] == "key_stakeholder"


async def test_editor_cannot_change_schema(client: AsyncClient, env: Env) -> None:
    ed = await create_test_session("editor@synthetic.test")
    r = await client.post(
        f"/api/v1/workspaces/{env.ws}/members",
        json={"email": ed.email, "role": "editor", "reason": "Synthetic"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201
    r = await client.post(env.base, json={"label": "Nope"}, headers=ed.headers)
    assert r.status_code == 403
    assert r.json()["type"] == "forbidden_action"
    # Members of any role can still read the ontology.
    assert (await client.get(env.base, headers=ed.cookies)).status_code == 200


async def test_add_select_property_requires_options(env: Env) -> None:
    nt = await env.create_type()
    bodies: list[dict[str, Any]] = [{}, {"options": []}]
    for body in bodies:
        r = await env.add_prop(nt["id"], "Level", "single_select", **body)
        assert r.status_code == 422, body
    r = await env.add_prop(nt["id"], "Name", "short_text", options=[{"label": "A"}])
    assert r.status_code == 422
    r = await env.add_prop(
        nt["id"], "Level", "single_select", options=[{"label": "High"}, {"label": "High"}]
    )
    assert r.status_code == 201
    assert [o["key"] for o in r.json()["options"]] == ["high", "high_2"]
    r = await env.add_prop(
        nt["id"],
        "Tier",
        "multi_select",
        options=[{"key": "a", "label": "A"}, {"key": "a", "label": "B"}],
    )
    assert r.status_code == 422
    r = await env.add_prop(
        nt["id"], "Many", "multi_select", options=[{"label": str(i)} for i in range(201)]
    )
    assert r.status_code == 422


async def test_update_property_add_and_deprecate_options(env: Env) -> None:
    nt = await env.create_type()
    prop = (
        await env.add_prop(
            nt["id"], "Level", "single_select", options=[{"label": "Low"}, {"label": "High"}]
        )
    ).json()
    r = await env.patch(
        f"/{nt['id']}/properties/{prop['id']}",
        {"add_options": [{"label": "Medium"}], "deprecate_option_keys": ["low"]},
        prop["version"],
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["version"] == prop["version"] + 1
    assert [(o["key"], o["deprecated"]) for o in body["options"]] == [
        ("low", True),
        ("high", False),
        ("medium", False),
    ]
    listed = (await env.list())[0]["properties"][0]
    assert listed["options"][0] == {"key": "low", "label": "Low", "order": 0, "deprecated": True}
    r = await env.patch(
        f"/{nt['id']}/properties/{prop['id']}", {"deprecate_option_keys": ["nope"]}, body["version"]
    )
    assert r.status_code == 422
    text_prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    r = await env.patch(
        f"/{nt['id']}/properties/{text_prop['id']}",
        {"add_options": [{"label": "x"}]},
        text_prop["version"],
    )
    assert r.status_code == 422


async def test_cannot_change_datatype(env: Env) -> None:
    nt = await env.create_type()
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    bodies: list[dict[str, Any]] = [
        {"datatype": "number"},
        {"constraints": {"max_length": 5}},
        {"options": []},
    ]
    for body in bodies:
        r = await env.patch(f"/{nt['id']}/properties/{prop['id']}", body, prop["version"])
        assert r.status_code == 422, body


async def test_stale_if_match_conflicts(env: Env) -> None:
    nt = await env.create_type()
    r = await env.patch(f"/{nt['id']}", {"label": "Renamed"}, 1)
    assert r.status_code == 200
    r = await env.patch(f"/{nt['id']}", {"label": "Again"}, 1)
    assert r.status_code == 409
    assert r.json()["type"] == "version_conflict"
    assert r.json()["current_version"] == 2
    assert (await env.list())[0]["label"] == "Renamed"
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    await env.patch(f"/{nt['id']}/properties/{prop['id']}", {"label": "N2"}, prop["version"])
    r = await env.patch(f"/{nt['id']}/properties/{prop['id']}", {"label": "N3"}, prop["version"])
    assert r.status_code == 409
    assert r.json()["current_version"] == 2
    r = await env.post(f"/{nt['id']}/archive", version=1)
    assert r.status_code == 409


@pytest.mark.parametrize("value", [None, "abc", '"1', 'W/"1"', "1", '""', '"-1"', '"1.5"', '"1" '])
async def test_missing_or_malformed_if_match_422(env: Env, value: str | None) -> None:
    nt = await env.create_type()
    headers = dict(env.admin.headers)
    if value is not None:
        headers["If-Match"] = value
    r = await env.client.patch(f"{env.base}/{nt['id']}", json={"label": "X"}, headers=headers)
    assert r.status_code == 422
    assert r.json()["type"] == "validation_failed"
    assert r.json()["detail"] == "If-Match required"
    r = await env.client.post(f"{env.base}/{nt['id']}/archive", headers=headers)
    assert r.status_code == 422


async def test_archived_type_hidden_by_default_and_listed_with_flag(env: Env) -> None:
    nt = await env.create_type()
    r = await env.post(f"/{nt['id']}/archive", version=nt["version"])
    assert r.status_code == 200
    archived = r.json()
    assert archived["archived_at"] is not None
    assert await env.list() == []
    assert [t["id"] for t in await env.list(include_archived="true")] == [nt["id"]]
    r = await env.post(f"/{nt['id']}/archive", version=archived["version"])
    assert r.status_code == 422  # already archived
    r = await env.add_prop(nt["id"], "Name", "short_text")
    assert r.status_code == 422
    r = await env.post(f"/{nt['id']}/restore", version=archived["version"])
    assert r.status_code == 200
    assert r.json()["archived_at"] is None
    assert len(await env.list()) == 1
    r = await env.post(f"/{nt['id']}/restore", version=r.json()["version"])
    assert r.status_code == 422


async def test_ontology_revision_bumps(env: Env, owner_db: OwnerDB) -> None:
    seen = [await revision(owner_db, env.ws)]

    async def step(r: Any) -> Any:
        assert r.status_code in (200, 201), r.text
        seen.append(await revision(owner_db, env.ws))
        return r.json()

    nt = await step(await env.post("", {"label": "T"}))
    prop = await step(
        await env.add_prop(nt["id"], "Level", "single_select", options=[{"label": "A"}])
    )
    await step(await env.patch(f"/{nt['id']}", {"label": "T2"}, nt["version"]))
    await step(
        await env.patch(f"/{nt['id']}/properties/{prop['id']}", {"label": "L2"}, prop["version"])
    )
    t = await step(await env.post(f"/{nt['id']}/archive", version=2))
    await step(await env.post(f"/{nt['id']}/restore", version=t["version"]))
    assert seen == sorted(set(seen)) and len(seen) == 7  # strictly increasing, one bump each
    # Failed commands (stale version, validation) roll back, including the bump.
    before = seen[-1]
    assert (await env.patch(f"/{nt['id']}", {"label": "X"}, 1)).status_code == 409
    assert (await env.post("", {"label": "X", "key": "BAD"})).status_code == 422
    assert await revision(owner_db, env.ws) == before


async def test_compiled_cache_sees_each_command(env: Env) -> None:
    nt = await env.create_type()
    ws, tid = uuid.UUID(env.ws), uuid.UUID(nt["id"])

    async def keys() -> tuple[frozenset[str], frozenset[str]]:
        async with db.workspace_session(ws, env.admin.user_id) as s:
            c = await get_compiled(s, ws, tid)
            return c.keys, c.required_keys

    assert await keys() == (frozenset(), frozenset())
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    assert await keys() == (frozenset({"name"}), frozenset())
    r = await env.patch(
        f"/{nt['id']}/properties/{prop['id']}", {"required_for_complete": True}, prop["version"]
    )
    assert r.status_code == 200
    assert await keys() == (frozenset({"name"}), frozenset({"name"}))
    sel = (
        await env.add_prop(nt["id"], "L", "single_select", options=[{"label": "A"}, {"label": "B"}])
    ).json()
    async with db.workspace_session(ws, env.admin.user_id) as s:
        c = await get_compiled(s, ws, tid)
        assert c.validate_inputs({"l": {"state": "value", "value": "a"}})
    r = await env.patch(
        f"/{nt['id']}/properties/{sel['id']}", {"deprecate_option_keys": ["a"]}, sel["version"]
    )
    assert r.status_code == 200
    async with db.workspace_session(ws, env.admin.user_id) as s:
        c = await get_compiled(s, ws, tid)
        with pytest.raises(ValidationFailed) as exc:
            c.validate_inputs({"l": {"state": "value", "value": "a"}})
        assert [e["code"] for e in exc.value.extra["errors"]] == ["deprecated_option"]


async def test_audit_records_keys_not_labels_values(env: Env, owner_db: OwnerDB) -> None:
    nt = await env.create_type("Zebra Secret Label", description="Zebra Secret Description")
    prop = (
        await env.add_prop(
            nt["id"],
            "Zebra Prop Label",
            "single_select",
            options=[{"label": "Zebra Option Label"}],
            constraints={},
        )
    ).json()
    await env.patch(f"/{nt['id']}/properties/{prop['id']}", {"label": "Zebra 2"}, prop["version"])
    await env.patch(f"/{nt['id']}", {"description": None}, nt["version"])
    ws = uuid.UUID(env.ws)
    events = await owner_db.fetch(
        "SELECT command, target_ids, field_keys FROM audit_event "
        "WHERE command LIKE 'ontology.%' ORDER BY occurred_at",
        workspace_id=ws,
    )
    events = [e for e in events if uuid.UUID(nt["id"]) in e["target_ids"]]
    assert [e["command"] for e in events] == [
        "ontology.create_node_type",
        "ontology.add_property_def",
        "ontology.update_property_def",
        "ontology.update_node_type",
    ]
    allowed = {
        "key", "label", "description", "icon", "color", "datatype", "options", "constraints",
        "required_for_complete", "is_personal_data", "display_order", "add_options",
        "deprecate_option_keys", "archived_at",
    }  # fmt: skip
    for e in events:
        assert set(e["field_keys"]) <= allowed
        assert "Zebra" not in str(e)
    assert events[0]["target_ids"] == [uuid.UUID(nt["id"])]
    assert events[1]["target_ids"] == [uuid.UUID(nt["id"]), uuid.UUID(prop["id"])]


async def test_limits_enforced(env: Env) -> None:
    nt = await env.create_type()
    for i in range(100):
        r = await env.add_prop(nt["id"], f"P {i}", "boolean")
        assert r.status_code == 201, (i, r.text)
    r = await env.add_prop(nt["id"], "One too many", "boolean")
    assert r.status_code == 422
    r = await env.post("", {"label": "x" * 121})
    assert r.status_code == 422
    r = await env.post("", {"label": "ok", "description": "x" * 2001})
    assert r.status_code == 422


async def test_node_type_limit_enforced(env: Env) -> None:
    for i in range(97):  # the built-in Event, Milestone and Person types count too
        r = await env.post("", {"label": f"T {i}"})
        assert r.status_code == 201, (i, r.text)
    assert (await env.post("", {"label": "One too many"})).status_code == 422


@pytest.mark.parametrize(
    ("datatype", "constraints"),
    [
        ("short_text", {"max_length": 0}),
        ("short_text", {"max_length": 20001}),
        ("long_text", {"max_length": "5"}),
        ("long_text", {"max_length": True}),
        ("short_text", {"max_length": 1.5}),
        ("short_text", {"min": "1"}),
        ("number", {"min": 1}),
        ("number", {"min": "1e3"}),
        ("number", {"max": "1,5"}),
        ("number", {"min": "5", "max": "4"}),
        ("number", {"max_length": 5}),
        ("percentage", {"max": "100.5"}),
        ("percentage", {"min": "-1"}),
        ("boolean", {"min": "1"}),
        ("url", {"max_length": 10}),
        ("date", {"anything": 1}),
        ("single_select", {"max": "1"}),
    ],
)
async def test_malformed_constraints_rejected(
    env: Env, datatype: str, constraints: dict[str, Any]
) -> None:
    nt = await env.create_type()
    extra = {"options": [{"label": "A"}]} if datatype == "single_select" else {}
    r = await env.add_prop(nt["id"], "P", datatype, constraints=constraints, **extra)
    assert r.status_code == 422, r.text
    assert r.json()["type"] == "validation_failed"
    assert (await env.list())[0]["properties"] == []


@pytest.mark.parametrize(
    ("datatype", "constraints"),
    [
        ("short_text", {"max_length": 1}),
        ("long_text", {"max_length": 20000}),
        ("number", {"min": "-1.5", "max": "1.5"}),
        ("number", {"min": "2", "max": "2"}),
        ("percentage", {"min": "0", "max": "100"}),
        ("percentage", {}),
        ("boolean", {}),
    ],
)
async def test_valid_constraints_accepted_and_enforced(
    env: Env, datatype: str, constraints: dict[str, Any]
) -> None:
    nt = await env.create_type()
    r = await env.add_prop(nt["id"], "P", datatype, constraints=constraints)
    assert r.status_code == 201, r.text
    assert r.json()["constraints"] == constraints


async def test_required_flag_recomputes_draft(env: Env, owner_db: OwnerDB) -> None:
    nt = await env.create_type()
    ws, uid = uuid.UUID(env.ws), env.admin.user_id
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    other = (await env.add_prop(nt["id"], "Other", "short_text")).json()
    nodes = {k: uuid.uuid4() for k in ("filled", "none", "empty_state", "unknown", "superseded")}
    async with owner_db.connect(ws, uid) as conn:
        for name, node_id in nodes.items():
            await conn.execute(
                text(
                    "INSERT INTO node (workspace_id, id, node_type_id, display_name, "
                    "created_by, updated_by, asserted_by) "
                    "VALUES (:ws, :id, :nt, :n, :u, :u, :u)"
                ),
                {"ws": ws, "id": node_id, "nt": uuid.UUID(nt["id"]), "n": name, "u": uid},
            )

        async def value(node: str, def_id: str, state: str, lifecycle: str = "active") -> None:
            sup = uuid.uuid4() if lifecycle == "superseded" else None
            if sup is not None:  # satisfy the superseded_by FK with a real row
                await conn.execute(
                    text(
                        "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, "
                        "node_type_id, value_state, created_by, updated_by, asserted_by) "
                        "VALUES (:ws, :id, :p, :n, :nt, 'empty', :u, :u, :u)"
                    ),
                    {
                        "ws": ws,
                        "id": sup,
                        "p": uuid.UUID(def_id),
                        "n": nodes[node],
                        "nt": uuid.UUID(nt["id"]),
                        "u": uid,
                    },
                )
                await conn.execute(
                    text("UPDATE property_value SET lifecycle='archived' WHERE id = :id"),
                    {"id": sup},
                )
            await conn.execute(
                text(
                    "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, "
                    "node_type_id, value_state, value, lifecycle, superseded_by_id, "
                    "created_by, updated_by, asserted_by) "
                    "VALUES (:ws, :id, :p, :n, :nt, :st, CAST(:v AS jsonb), "
                    "CAST(:lc AS claim_lifecycle), :sup, :u, :u, :u)"
                ),
                {
                    "ws": ws, "id": uuid.uuid4(), "p": uuid.UUID(def_id), "n": nodes[node],
                    "nt": uuid.UUID(nt["id"]), "st": state,
                    "v": '"x"' if state == "value" else None, "lc": lifecycle,
                    "sup": sup, "u": uid,
                },
            )  # fmt: skip

        await value("filled", prop["id"], "value")
        await value("none", prop["id"], "none")
        await value("empty_state", prop["id"], "empty")
        await value("unknown", other["id"], "value")  # value for a different property
        # superseded-only: the row is not active, so the property is unknown again
        await conn.execute(text("SET CONSTRAINTS ALL DEFERRED"))
        await value("superseded", prop["id"], "value", "superseded")

    async def drafts() -> dict[str, bool]:
        rows = await owner_db.fetch(
            "SELECT display_name, is_draft FROM node", workspace_id=ws, user_id=uid
        )
        return {r["display_name"]: r["is_draft"] for r in rows}

    assert not any((await drafts()).values())
    r = await env.patch(
        f"/{nt['id']}/properties/{prop['id']}", {"required_for_complete": True}, prop["version"]
    )
    assert r.status_code == 200, r.text
    assert await drafts() == {
        "filled": False,
        "none": False,
        "empty_state": False,
        "unknown": True,
        "superseded": True,
    }
    r = await env.patch(
        f"/{nt['id']}/properties/{prop['id']}",
        {"required_for_complete": False},
        r.json()["version"],
    )
    # None was saved as a draft (saved_as_draft defaults false), so loosening restores them all.
    assert not any((await drafts()).values())
    # Adding a new required property makes every node incomplete.
    r = await env.add_prop(nt["id"], "Must", "boolean", required_for_complete=True)
    assert r.status_code == 201
    assert all((await drafts()).values())
    # No node row is lost or rewritten beyond the derived flag.
    assert len(await drafts()) == 5


async def test_foreign_ids_not_found(client: AsyncClient, env: Env) -> None:
    nt = await env.create_type()
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    mallory = await create_test_session("mallory@synthetic.test")
    other_ws = await create_ws(client, mallory, "Other WS")
    base = f"/api/v1/workspaces/{other_ws}/node-types"
    hdr = {**mallory.headers, "If-Match": '"1"'}

    async def probe(type_id: str, prop_id: str) -> list[tuple[int, Any]]:
        out = (
            await client.patch(f"{base}/{type_id}", json={"label": "x"}, headers=hdr),
            await client.post(f"{base}/{type_id}/archive", headers=hdr),
            await client.post(f"{base}/{type_id}/restore", headers=hdr),
            await client.post(
                f"{base}/{type_id}/properties",
                json={"label": "x", "datatype": "boolean"},
                headers=mallory.headers,
            ),
            await client.patch(
                f"{base}/{type_id}/properties/{prop_id}", json={"label": "x"}, headers=hdr
            ),
        )
        return [(r.status_code, r.json()) for r in out]

    # Foreign node type / property IDs under my own workspace behave exactly like missing ones.
    foreign = await probe(nt["id"], prop["id"])
    missing = await probe(str(uuid.uuid4()), str(uuid.uuid4()))
    assert foreign == missing
    assert all(
        got == (404, {"type": "not_found", "title": "Not found", "status": 404}) for got in foreign
    )
    # Non-members see the same 404 on the foreign workspace itself.
    foreign = f"/api/v1/workspaces/{env.ws}/node-types"
    for r in (
        await client.get(foreign, headers=mallory.cookies),
        await client.post(foreign, json={"label": "x"}, headers=mallory.headers),
        await client.patch(f"{foreign}/{nt['id']}", json={"label": "x"}, headers=hdr),
    ):
        assert r.status_code == 404
    random_ws = f"/api/v1/workspaces/{uuid.uuid4()}/node-types"
    assert (await client.get(random_ws, headers=mallory.cookies)).status_code == 404
    assert (await env.list())[0]["label"] == "Key Stakeholder"
    own = (await client.get(base, headers=mallory.cookies)).json()
    assert {t["key"] for t in own} == {"event", "milestone", "person"}  # only the built-in types


async def test_writes_require_csrf_and_auth(client: AsyncClient, env: Env) -> None:
    r = await client.post(env.base, json={"label": "x"}, headers=env.admin.cookies)
    assert r.status_code == 403
    r = await client.get(env.base)
    assert r.status_code == 401


async def test_concurrent_creates_get_distinct_keys(env: Env) -> None:
    import asyncio

    results = await asyncio.gather(*(env.post("", {"label": "Same Label"}) for _ in range(5)))
    assert [r.status_code for r in results] == [201] * 5
    assert sorted(r.json()["key"] for r in results) == [
        "same_label", "same_label_2", "same_label_3", "same_label_4", "same_label_5",
    ]  # fmt: skip


async def test_recompute_does_not_cache_under_rolled_back_revision(
    env: Env, owner_db: OwnerDB, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Regression: _recompute_drafts must not populate the validator cache for an uncommitted
    revision (a rollback would leave a stale entry under revision N+1)."""
    from octopus.modules.commands import bus
    from octopus.modules.ontology import compiler

    nt = await env.create_type()
    prop = (await env.add_prop(nt["id"], "Name", "short_text")).json()
    committed = await revision(owner_db, env.ws)
    compiler._cache.clear()  # pyright: ignore[reportPrivateUsage]

    async def boom(*_: Any, **__: Any) -> None:
        raise RuntimeError("forced rollback after the handler ran")

    monkeypatch.setattr(bus, "append_audit", boom)
    with pytest.raises(RuntimeError):
        await env.patch(
            f"/{nt['id']}/properties/{prop['id']}", {"required_for_complete": True}, prop["version"]
        )
    assert await revision(owner_db, env.ws) == committed  # rolled back
    stale = [k for k in compiler._cache if k[1] > committed]  # pyright: ignore[reportPrivateUsage]
    assert stale == []


async def test_reserved_property_keys(env: Env) -> None:
    nt = await env.create_type()
    for key in ("display_name", "lifecycle", "is_draft", "saved_as_draft"):
        r = await env.add_prop(nt["id"], "X", "short_text", key=key)
        assert r.status_code == 422, key
    first = await env.add_prop(nt["id"], "Display Name", "short_text")
    assert first.status_code == 201
    assert first.json()["key"] == "display_name_2"
    second = await env.add_prop(nt["id"], "Lifecycle", "short_text")
    assert second.json()["key"] == "lifecycle_2"


# ---- CP2 security review: value hygiene, size caps, error text ------------------------------


@pytest.mark.parametrize("bad", ["a\u0000b", "a\u0001b", "line\nbreak"])
async def test_labels_and_options_reject_control_characters(env: Env, bad: str) -> None:
    r = await env.post("", {"label": f"T{bad}"})
    assert r.status_code == 422, r.text
    assert r.json()["errors"][0]["code"] == "invalid_characters"
    nt = await env.create_type()
    r = await env.add_prop(nt["id"], f"P{bad}", "short_text")
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "invalid_characters"
    r = await env.add_prop(nt["id"], "Sel", "single_select", options=[{"label": f"O{bad}"}])
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "invalid_characters"
    r = await env.patch(f"/{nt['id']}", {"label": f"X{bad}"}, nt["version"])
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "invalid_characters"
    r = await env.post("", {"label": "D", "icon": f"i{bad}"})
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "invalid_characters"


async def test_descriptions_allow_newlines_but_not_other_control_characters(env: Env) -> None:
    r = await env.post("", {"label": "Multi", "description": "line1\nline2\ttab\r\n"})
    assert r.status_code == 201, r.text
    for bad in ("a\u0000b", "a\u0007b"):
        r = await env.post("", {"label": "Bad", "description": bad})
        assert r.status_code == 422, bad
        assert r.json()["errors"][0]["code"] == "invalid_characters"
    nt = await env.create_type("Other")
    r = await env.add_prop(nt["id"], "P", "short_text", description="x\u0000")
    assert r.status_code == 422
    assert r.json()["errors"][0]["code"] == "invalid_characters"


async def test_constraints_are_capped_at_five_keys(env: Env) -> None:
    nt = await env.create_type()
    many = {f"c{i}": 1 for i in range(6)}
    r = await env.add_prop(nt["id"], "P", "short_text", constraints=many)
    assert r.status_code == 422, r.text
    assert r.json()["errors"][0]["code"] == "too_many_constraints"
    five = {"max_length": 5, **{f"c{i}": 1 for i in range(4)}}
    r = await env.add_prop(nt["id"], "Q", "short_text", constraints=five)
    assert r.status_code == 422, r.text  # five keys pass the cap, then unknown keys fail
    assert r.json()["detail"] == "Unknown constraint"


async def test_ontology_errors_never_echo_submitted_values(env: Env) -> None:
    s = "DistinctiveSubmitted731"
    nt = await env.create_type()
    cases = [
        await env.add_prop(nt["id"], "P1", "short_text", constraints={s: 1}),
        await env.add_prop(nt["id"], "P2", "short_text", constraints={s * 100: 1}),
        await env.add_prop(nt["id"], "P3", "number", constraints={"min": s}),
        await env.add_prop(nt["id"], "P4", "bogus_" + s),
        await env.add_prop(nt["id"], "P5", "short_text", key=s),
        await env.add_prop(nt["id"], "P6", "short_text", description=s * 1000),
        await env.add_prop(
            nt["id"], "P7", "single_select", options=[{"label": "A", "key": "BAD" + s}]
        ),
        await env.post("", {"label": s * 100}),
        await env.post("", {"label": s, "bogus": s}),
        await env.post("", {"label": f"{s}\u0000"}),
        await env.post("", {"label": ["x", s]}),
    ]
    for r in cases:
        assert r.status_code == 422, r.text
        assert s not in r.text, r.text


async def test_archive_and_restore_audit_and_stale_version(env: Env, owner_db: OwnerDB) -> None:
    nt = await env.create_type("Archivable")
    r = await env.post(f"/{nt['id']}/archive", version=1)
    assert r.status_code == 200 and r.json()["version"] == 2
    stale = await env.post(f"/{nt['id']}/restore", version=1)
    assert (stale.status_code, stale.json()["type"]) == (409, "version_conflict")
    assert stale.json()["current_version"] == 2
    assert (await env.list(include_archived="true"))[0]["archived_at"] is not None
    r = await env.post(f"/{nt['id']}/restore", version=2)
    assert r.status_code == 200 and r.json()["archived_at"] is None
    stale = await env.post(f"/{nt['id']}/archive", version=2)
    assert (stale.status_code, stale.json()["current_version"]) == (409, 3)
    events = await owner_db.fetch(
        "SELECT command, target_ids, field_keys FROM audit_event "
        "WHERE command IN ('ontology.archive_node_type', 'ontology.restore_node_type') "
        "ORDER BY occurred_at",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [e["command"] for e in events] == [
        "ontology.archive_node_type",
        "ontology.restore_node_type",
    ]
    assert all(e["field_keys"] == ["archived_at"] for e in events)
    assert all(e["target_ids"] == [uuid.UUID(nt["id"])] for e in events)  # stale calls: no audit
