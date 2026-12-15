"""M1.2 ontology core: property default values, constraints and icons (Internal Only is removed)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from octopus.modules.ontology.compiler import PropertyDefSpec, validate_default
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_nodes import Env, val
from tests.test_workspaces import create_ws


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
    return Env(client, admin, editor, ws)


async def _node_type(env: Env, **body: Any) -> dict[str, Any]:
    r = await env.admin_post("/node-types", {"label": "Synthetic Type", **body})
    assert r.status_code == 201, r.text
    return r.json()


async def _prop(env: Env, type_id: str, **body: Any) -> Any:
    return await env.admin_post(f"/node-types/{type_id}/properties", body)


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event WHERE command = :c ORDER BY occurred_at",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )


REASON = "Synthetic reason: the type no longer holds client-sensitive notes"


def _codes(r: Any) -> list[str]:
    return [e["code"] for e in r.json().get("errors", [])]


async def test_distribution_default_is_removed(env: Env) -> None:
    """Internal Only is gone (ADR-0017): no `distribution_default` input or output anywhere."""
    nt = await _node_type(env)
    assert "distribution_default" not in nt
    r = await env.admin_post("/node-types", {"label": "Bad", "distribution_default": "standard"})
    assert r.status_code == 422
    r = await _prop(
        env, nt["id"], label="Notes", datatype="long_text", distribution_default="standard"
    )
    assert r.status_code == 422
    prop = (await _prop(env, nt["id"], label="Title", datatype="short_text")).json()
    assert "distribution_default" not in prop
    r = await env.admin_patch(
        f"/node-types/{nt['id']}/properties/{prop['id']}",
        {"distribution_default": "standard"},
        prop["version"],
    )
    assert r.status_code == 422
    r = await env.admin_patch(f"/node-types/{nt['id']}", {"confirm": True, "label": "X"}, 1)
    assert r.status_code == 422
    rt = await env.admin_post(
        "/relationship-types",
        {
            "label": "Advises",
            "forward_label": "advises",
            "inverse_label": "advised by",
        },
    )
    assert rt.status_code == 201, rt.text
    assert "distribution_default" not in rt.json()
    r = await env.admin_post(
        "/relationship-types",
        {
            "label": "Advises 2",
            "forward_label": "advises",
            "inverse_label": "advised by",
            "distribution_default": "standard",
        },
    )
    assert r.status_code == 422
    created = await env.create(nt["key"], "Synthetic Fresh", {"title": val("A")})
    assert created.status_code == 201, created.text
    assert "distribution" not in created.json()["claim"]
    assert "effective_distribution" not in created.json()["claim"]
    r = await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": nt["key"], "display_name": "Synthetic Other", "distribution": "x"},
        headers=env.editor.headers,
    )
    assert r.status_code == 422


async def test_default_value_validated(env: Env) -> None:
    nt = await _node_type(env)
    bad = [
        {"label": "Budget", "datatype": "number", "default_value": val("abc")},
        {"label": "Budget", "datatype": "number", "default_value": val(5)},
        {
            "label": "Budget",
            "datatype": "number",
            "constraints": {"max": "10"},
            "default_value": val("11"),
        },
        {
            "label": "Stage",
            "datatype": "single_select",
            "options": [{"label": "Early"}],
            "default_value": val("late"),
        },
        {"label": "Title", "datatype": "short_text", "default_value": val("   ")},
    ]
    for body in bad:
        r = await _prop(env, nt["id"], **body)
        assert r.status_code == 422, (body, r.text)
        assert _codes(r) == ["invalid_default"], (body, r.text)
        assert r.json()["errors"][0]["loc"] == ["body", "default_value"]
    # A malformed property input is rejected by the typed request model before the handler.
    r = await _prop(
        env, nt["id"], label="Title", datatype="short_text", default_value={"state": "maybe"}
    )
    assert r.status_code == 422 and r.json()["errors"][0]["loc"] == ["body", "default_value"]
    r = await _prop(env, nt["id"], label="Budget", datatype="number", default_value=val("12.50"))
    assert r.status_code == 201, r.text
    budget = r.json()
    assert budget["default_value"] == val("12.5")  # stored canonical
    r = await _prop(
        env,
        nt["id"],
        label="Stage",
        datatype="single_select",
        options=[{"label": "Early"}, {"label": "Late"}],
        default_value=val("early"),
    )
    assert r.status_code == 201, r.text
    stage = r.json()
    ok = await _prop(
        env, nt["id"], label="Flag", datatype="boolean", default_value={"state": "none"}
    )
    assert ok.status_code == 201 and ok.json()["default_value"] == {"state": "none"}
    path = f"/node-types/{nt['id']}/properties"
    r = await env.admin_patch(
        f"{path}/{budget['id']}", {"default_value": val("x")}, budget["version"]
    )
    assert r.status_code == 422 and "invalid_default" in _codes(r)
    r = await env.admin_patch(f"{path}/{budget['id']}", {"default_value": None}, budget["version"])
    assert r.status_code == 200 and r.json()["default_value"] is None
    # Deprecating the option used as default needs the default changed in the same request.
    r = await env.admin_patch(
        f"{path}/{stage['id']}", {"deprecate_option_keys": ["early"]}, stage["version"]
    )
    assert r.status_code == 422 and "invalid_default" in _codes(r)
    r = await env.admin_patch(
        f"{path}/{stage['id']}",
        {"deprecate_option_keys": ["early"], "default_value": val("late")},
        stage["version"],
    )
    assert r.status_code == 200, r.text


async def test_default_value_never_applied_by_server(env: Env, owner_db: OwnerDB) -> None:
    nt = await _node_type(env)
    r = await _prop(env, nt["id"], label="Budget", datatype="number", default_value=val("5"))
    assert r.status_code == 201, r.text
    r = await _prop(
        env, nt["id"], label="Title", datatype="short_text", default_value=val("Synthetic")
    )
    assert r.status_code == 201, r.text
    r = await env.create(nt["key"], "Synthetic Node", {})
    assert r.status_code == 201, r.text
    assert r.json()["properties"] == {}
    rows = await owner_db.fetch(
        "SELECT id FROM property_value WHERE node_id = :id",
        {"id": uuid.UUID(r.json()["id"])},
        uuid.UUID(env.ws),
    )
    assert rows == []


async def test_constraints_validated(env: Env) -> None:
    nt = await _node_type(env)
    cases: list[tuple[str, dict[str, Any]]] = [
        ("short_text", {"bogus": 1}),
        ("number", {"min": "5", "max": "1"}),
        ("number", {"step": "0"}),
        ("number", {"step": "-1"}),
        ("percentage", {"step": "101"}),
        ("date", {"precisions": []}),
        ("date", {"precisions": ["week"]}),
        ("date", {"precisions": ["day", "day"]}),
        ("date", {"precisions": "day"}),
        ("boolean", {"step": "1"}),
    ]
    for datatype, constraints in cases:
        r = await _prop(env, nt["id"], label="P", datatype=datatype, constraints=constraints)
        assert r.status_code == 422, (datatype, constraints, r.text)
        assert _codes(r) == ["invalid_constraint"], (datatype, constraints, r.text)
        assert r.json()["code"] == "invalid_constraint"

    r = await _prop(
        env, nt["id"], label="Amount", datatype="number", constraints={"min": "0", "step": "0.5"}
    )
    assert r.status_code == 201, r.text
    amount = r.json()
    r = await _prop(
        env, nt["id"], label="When", datatype="date", constraints={"precisions": ["month", "year"]}
    )
    assert r.status_code == 201, r.text
    when = r.json()
    r = await env.create(nt["key"], "S", {"amount": val("1.25")})
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "step_mismatch"
    r = await env.create(nt["key"], "S", {"when": val({"date": "2026-03-04", "precision": "day"})})
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "precision_not_allowed"
    r = await env.create(
        nt["key"],
        "S",
        {"amount": val("1.5"), "when": val({"date": "2026-03-01", "precision": "month"})},
    )
    assert r.status_code == 201, r.text

    # Existing definitions: loosening is allowed, tightening is not.
    path = f"/node-types/{nt['id']}/properties"
    for tighter in (
        {"min": "1", "step": "0.5"},
        {"min": "0", "step": "1"},
        {"min": "0", "max": "100", "step": "0.5"},
        {"min": "0", "step": "0.5", "bogus": 1},
    ):
        r = await env.admin_patch(f"{path}/{amount['id']}", {"constraints": tighter}, 1)
        assert r.status_code == 422, (tighter, r.text)
        assert _codes(r) == ["invalid_constraint"]
    r = await env.admin_patch(
        f"{path}/{amount['id']}", {"constraints": {"min": "-5", "step": "0.25"}}, 1
    )
    assert r.status_code == 200, r.text
    assert r.json()["constraints"] == {"min": "-5", "step": "0.25"}
    r = await env.admin_patch(f"{path}/{when['id']}", {"constraints": {"precisions": ["year"]}}, 1)
    assert r.status_code == 422 and _codes(r) == ["invalid_constraint"]
    r = await env.admin_patch(f"{path}/{when['id']}", {"constraints": {}}, 1)
    assert r.status_code == 200 and r.json()["constraints"] == {}


async def test_audit_has_no_default_values(env: Env, owner_db: OwnerDB) -> None:
    nt = await _node_type(env)
    r = await _prop(
        env,
        nt["id"],
        label="Title",
        datatype="short_text",
        default_value=val("ZebraDefault991"),
    )
    assert r.status_code == 201, r.text
    prop = r.json()
    r = await env.admin_patch(
        f"/node-types/{nt['id']}/properties/{prop['id']}",
        {"default_value": val("ZebraDefault992")},
        prop["version"],
    )
    assert r.status_code == 200, r.text
    rows = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command LIKE 'ontology.%'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert len(rows) == 3
    for row in rows:
        assert "ZebraDefault" not in str(row)
    keys = {k for row in rows for k in row["field_keys"]}
    assert "default_value" in keys


async def test_node_type_icon_must_be_known(env: Env) -> None:
    nt = await _node_type(env, icon="user")
    assert nt["icon"] == "user" and nt["icon_unrecognised"] is False
    none = await _node_type(env, label="No Icon", icon=None)
    assert none["icon"] is None and none["icon_unrecognised"] is False
    r = await env.admin_post("/node-types", {"label": "Rocket", "icon": "rocket-ship"})
    assert r.status_code == 422, r.text
    assert _codes(r) == ["unknown_icon"]
    r = await env.admin_patch(f"/node-types/{nt['id']}", {"icon": "rocket-ship"}, nt["version"])
    assert r.status_code == 422 and _codes(r) == ["unknown_icon"]
    r = await env.admin_patch(f"/node-types/{nt['id']}", {"icon": None}, nt["version"])
    assert r.status_code == 200 and r.json()["icon"] is None


async def test_legacy_icon_value_kept(env: Env, owner_db: OwnerDB) -> None:
    nt = await _node_type(env, icon="user")
    ws, nid = uuid.UUID(env.ws), uuid.UUID(nt["id"])
    async with owner_db.connect(ws, env.admin.user_id) as conn:
        await conn.execute(
            text("UPDATE node_type SET icon = 'not-an-icon' WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": nid},
        )
    got = (await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()[0]
    assert got["icon"] is None
    assert got["icon_unrecognised"] is True
    r = await env.admin_patch(f"/node-types/{nt['id']}", {"label": "Renamed"}, nt["version"])
    assert r.status_code == 200, r.text
    assert r.json()["icon_unrecognised"] is True
    rows = await owner_db.fetch(
        "SELECT icon FROM node_type WHERE id = :id", {"id": nid}, workspace_id=ws
    )
    assert rows == [{"icon": "not-an-icon"}]


def _spec(datatype: str, **extra: Any) -> PropertyDefSpec:
    return PropertyDefSpec.model_validate(
        {"id": uuid.uuid4(), "key": "p", "label": "P", "datatype": datatype, **extra}
    )


def test_validate_default_is_pure_and_returns_codes() -> None:
    number = _spec("number", constraints={"min": "0", "step": "0.5"})
    assert validate_default(number, val("1.5")) is None
    assert validate_default(number, {"state": "none"}) is None
    assert validate_default(number, val("-1")) == "out_of_range"
    assert validate_default(number, val("0.25")) == "step_mismatch"
    assert validate_default(number, val(1)) == "invalid_type"
    assert validate_default(number, {"state": "maybe"}) == "invalid_input"
    options = [{"key": "a", "label": "A"}, {"key": "b", "label": "B", "deprecated": True}]
    select = _spec("single_select", options=options)
    assert validate_default(select, val("a")) is None
    assert validate_default(select, val("b")) == "deprecated_option"
    when = _spec("date", constraints={"precisions": ["year"]})
    assert validate_default(when, val({"date": "2026-01-01", "precision": "year"})) is None
    assert (
        validate_default(when, val({"date": "2026-01-01", "precision": "day"}))
        == "precision_not_allowed"
    )


async def test_ai_origin_ontology_edit_is_audited_as_ai(env: Env, owner_db: OwnerDB) -> None:
    from octopus.modules.commands.bus import WorkspaceContext, dispatch
    from octopus.modules.ontology.commands import UpdateNodeType, handle_update_node_type

    nt = await _node_type(env)
    ai = WorkspaceContext(
        workspace_id=uuid.UUID(env.ws), user_id=env.admin.user_id, request_id="r-ai", origin="ai"
    )
    nt_id = uuid.UUID(nt["id"])
    out = await dispatch(
        ai,
        UpdateNodeType(node_type_id=nt_id, expected_version=nt["version"], label="Renamed"),
        handle_update_node_type,
    )
    assert out.value.label == "Renamed"
    rows = await owner_db.fetch(
        "SELECT actor_kind, source FROM audit_event WHERE command = 'ontology.update_node_type'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert rows == [{"actor_kind": "ai_for_user", "source": "ai"}]


async def test_step_counts_from_zero_not_min(env: Env) -> None:
    nt = await _node_type(env)
    r = await _prop(
        env, nt["id"], label="Amount", datatype="number", constraints={"min": "0.1", "step": "0.5"}
    )
    assert r.status_code == 201, r.text
    assert (await env.create(nt["key"], "S", {"amount": val("0.5")})).status_code == 201
    r = await env.create(nt["key"], "S", {"amount": val("0.6")})
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "step_mismatch"
    r = await env.create(nt["key"], "S", {"amount": val("0")})
    # Below min uses the existing range code (the compiler has no separate below_min code).
    assert r.status_code == 422 and r.json()["errors"][0]["code"] == "out_of_range"


async def test_money_date_range_user_ref_definitions_and_values(env: Env) -> None:
    nt = await _node_type(env)
    for label, datatype, constraints in (
        ("Budget", "money", {"currencies": ["EUR", "CHF"], "min": "0"}),
        ("Period", "date_range", {}),
        ("Owner", "user_ref", {}),
    ):
        r = await _prop(env, nt["id"], label=label, datatype=datatype, constraints=constraints)
        assert r.status_code == 201, r.text
        assert r.json()["datatype"] == datatype
    listed = (await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
    by_key = {p["key"]: p for p in next(t for t in listed if t["id"] == nt["id"])["properties"]}
    assert by_key["budget"]["constraints"] == {"currencies": ["CHF", "EUR"], "min": "0"}

    period = {
        "from": {"date": "2026-03-01", "precision": "month"},
        "to": {"date": "2026-03-15", "precision": "day"},
    }
    r = await env.create(
        nt["key"],
        "Synthetic Programme",
        {
            "budget": val({"amount": "1250000.00", "currency": "CHF"}),
            "period": val(period),
            "owner": val(str(env.editor.user_id)),
        },
    )
    assert r.status_code == 201, r.text
    props = r.json()["properties"]
    # The amount is stored canonically, like a number.
    assert props["budget"]["value"] == {"amount": "1250000", "currency": "CHF"}
    assert props["period"]["value"] == period
    assert props["owner"]["value"] == str(env.editor.user_id)

    bad = {
        "budget": val({"amount": "10", "currency": "USD"}),
        "period": val({"from": {"status": "open"}, "to": {"status": "open"}}),
    }
    r = await env.create(nt["key"], "Bad", bad)
    assert r.status_code == 422
    assert {(e["loc"][1], e["code"]) for e in r.json()["errors"]} == {
        ("budget", "currency_not_allowed"),
        ("period", "invalid_bound"),
    }


async def test_money_constraints_validated_and_loosened(env: Env) -> None:
    nt = await _node_type(env)
    for constraints in (
        {"currencies": ["chf"]},
        {"currencies": ["XYZ"]},
        {"currencies": ["CHF", "CHF"]},
        {"currencies": "CHF"},
        {"currencies": ["CHF"] * 21},
        {"step": "1"},
        {"min": "5", "max": "1"},
    ):
        r = await _prop(env, nt["id"], label="Fee", datatype="money", constraints=constraints)
        assert r.status_code == 422, (constraints, r.text)
        assert _codes(r) == ["invalid_constraint"], constraints
    for datatype in ("date_range", "user_ref"):
        r = await _prop(env, nt["id"], label="X", datatype=datatype, constraints={"min": "1"})
        assert r.status_code == 422 and _codes(r) == ["invalid_constraint"]
    r = await _prop(env, nt["id"], label="Any", datatype="money", constraints={"currencies": []})
    assert r.status_code == 201 and r.json()["constraints"] == {}  # empty means any
    r = await _prop(
        env, nt["id"], label="Fee", datatype="money", constraints={"currencies": ["EUR"]}
    )
    assert r.status_code == 201, r.text
    fee = r.json()
    path = f"/node-types/{nt['id']}/properties/{fee['id']}"
    r = await env.admin_patch(path, {"constraints": {"currencies": ["CHF"]}}, 1)
    assert r.status_code == 422 and _codes(r) == ["invalid_constraint"]  # drops EUR: tighter
    r = await env.admin_patch(path, {"constraints": {"currencies": ["EUR"], "min": "0"}}, 1)
    assert r.status_code == 422 and _codes(r) == ["invalid_constraint"]  # adds a bound: tighter
    r = await env.admin_patch(path, {"constraints": {"currencies": ["CHF", "EUR"]}}, 1)
    assert r.status_code == 200, r.text
    r = await env.admin_patch(path, {"constraints": {}}, 2)  # any currency: looser
    assert r.status_code == 200 and r.json()["constraints"] == {}
    r = await env.admin_patch(path, {"constraints": {"currencies": ["EUR"]}}, 3)
    assert r.status_code == 422 and _codes(r) == ["invalid_constraint"]


async def test_user_ref_requires_current_member(client: AsyncClient, env: Env) -> None:
    nt = await _node_type(env)
    assert (await _prop(env, nt["id"], label="Owner", datatype="user_ref")).status_code == 201
    assert (await _prop(env, nt["id"], label="Note", datatype="short_text")).status_code == 201
    # A user of another workspace is not a member here, and must behave like any stranger.
    outsider = await create_test_session("outsider@synthetic.test")
    await create_ws(client, outsider)
    for stranger in (str(outsider.user_id), str(uuid.uuid4())):
        r = await env.create(nt["key"], "S", {"owner": val(stranger)})
        assert r.status_code == 422, r.text
        assert r.json()["errors"] == [
            {
                "loc": ["properties", "owner", "value"],
                "code": "not_a_member",
                "msg": "User is not a member of this workspace.",
            }
        ]
    r = await env.create(nt["key"], "S", {"owner": val(str(env.editor.user_id).upper())})
    assert r.status_code == 422 and _codes(r) == ["invalid_format"]

    r = await env.create(nt["key"], "S", {"owner": val(str(env.editor.user_id))}, who="admin")
    assert r.status_code == 201, r.text
    node = r.json()
    r = await client.delete(f"{env.root}/members/{env.editor.user_id}", headers=env.admin.headers)
    assert r.status_code == 204, r.text
    # The former member's value is kept; an unrelated edit (and re-sending it unchanged) passes.
    r = await env.patch(
        node["id"],
        {"properties": {"note": val("x"), "owner": val(str(env.editor.user_id))}},
        node["version"],
        who="admin",
    )
    assert r.status_code == 200, r.text
    node = r.json()
    assert node["properties"]["owner"]["value"] == str(env.editor.user_id)
    r = await env.patch(
        node["id"], {"properties": {"owner": val(str(env.admin.user_id))}}, node["version"], "admin"
    )
    assert r.status_code == 200, r.text
    node = r.json()
    # Writing the former member anew is rejected.
    r = await env.patch(
        node["id"],
        {"properties": {"owner": val(str(env.editor.user_id))}},
        node["version"],
        "admin",
    )
    assert r.status_code == 422 and _codes(r) == ["not_a_member"]
