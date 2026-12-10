"""M1.2 Task 3: explicit active vs draft save on nodes (S01 server side, plan decisions 1, 7)."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.commands.policy import POLICY
from octopus.modules.graph.commands import CreateNode, UpdateNode, handle_create_node
from octopus.platform.errors import ForbiddenAction, ValidationFailed
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_nodes import EMPTY, Env, val
from tests.test_workspaces import create_ws

BUDGET_MSG = "Budget is required for an active record. Fill it in or save as draft."

PROJECT_PROPS: list[dict[str, Any]] = [
    # Display order is creation order (Sponsor, Owner, Budget, Note), not alphabetical: the
    # errors and the response list missing keys in display order.
    {"label": "Sponsor", "datatype": "short_text", "required_for_complete": True},
    {"label": "Owner", "datatype": "short_text"},
    {"label": "Budget", "datatype": "number", "required_for_complete": True},
    {"label": "Note", "datatype": "short_text"},
]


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


@pytest.fixture
async def project(env: Env) -> dict[str, Any]:
    nt = await env.make_type("Project", [])
    r = await env.admin_post(
        f"/node-types/{nt['id']}/properties",
        {"label": "Budget", "datatype": "number", "required_for_complete": True},
    )
    assert r.status_code == 201, r.text
    r = await env.admin_post(
        f"/node-types/{nt['id']}/properties", {"label": "Note", "datatype": "short_text"}
    )
    assert r.status_code == 201, r.text
    return nt


async def _create(
    env: Env, type_key: str, name: str, props: dict[str, Any], mode: str | None = None
) -> Any:
    body: dict[str, Any] = {"node_type_key": type_key, "display_name": name, "properties": props}
    if mode is not None:
        body["mode"] = mode
    return await env.client.post(f"{env.root}/nodes", json=body, headers=env.editor.headers)


async def _node_count(owner_db: OwnerDB, env: Env) -> int:
    rows = await owner_db.fetch("SELECT count(*) AS n FROM node", workspace_id=uuid.UUID(env.ws))
    return int(rows[0]["n"])


async def _value_count(owner_db: OwnerDB, env: Env) -> int:
    rows = await owner_db.fetch(
        "SELECT count(*) AS n FROM property_value", workspace_id=uuid.UUID(env.ws)
    )
    return int(rows[0]["n"])


async def test_create_active_missing_required_rejected(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    for mode in ("active", None):  # active is the default
        r = await _create(env, project["key"], "Synthetic Alpha", {"note": val("x")}, mode)
        assert r.status_code == 422, r.text
        body = r.json()
        assert body["type"] == "validation_failed"
        assert body["errors"] == [
            {"loc": ["properties", "budget"], "code": "missing_required", "msg": BUDGET_MSG}
        ]
    assert await _node_count(owner_db, env) == 0
    assert await _value_count(owner_db, env) == 0


async def test_create_active_reports_field_errors_first(env: Env, project: dict[str, Any]) -> None:
    # A per-field error is reported on its own (draft validation runs first).
    r = await _create(env, project["key"], "S", {"note": val(5)}, "active")
    assert r.status_code == 422
    assert [e["code"] for e in r.json()["errors"]] == ["invalid_type"]


async def test_create_active_empty_or_none_answers_required(
    env: Env, project: dict[str, Any]
) -> None:
    r = await _create(env, project["key"], "S", {"budget": EMPTY}, "active")
    assert r.status_code == 201, r.text
    assert r.json()["is_draft"] is False
    assert r.json()["missing_required"] == []


async def test_missing_required_in_display_order(env: Env) -> None:
    nt = await env.make_type("Initiative", PROJECT_PROPS)
    r = await _create(env, nt["key"], "S", {}, "active")
    assert r.status_code == 422
    assert [e["loc"] for e in r.json()["errors"]] == [
        ["properties", "sponsor"],
        ["properties", "budget"],
    ]
    r = await _create(env, nt["key"], "S", {}, "draft")
    assert r.status_code == 201, r.text
    assert r.json()["missing_required"] == ["sponsor", "budget"]


async def test_create_draft_missing_required_accepted_and_flagged(
    env: Env, project: dict[str, Any]
) -> None:
    r = await _create(env, project["key"], "Synthetic Draft", {"note": val("x")}, "draft")
    assert r.status_code == 201, r.text
    node = r.json()
    assert node["is_draft"] is True
    assert node["missing_required"] == ["budget"]
    got = (await env.get(node["id"])).json()
    assert got["missing_required"] == ["budget"]
    assert got["is_draft"] is True


async def test_update_active_rejects_missing_required_keeps_draft_path(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    # A CP2-style incomplete node: saved earlier without its required value.
    r = await _create(env, project["key"], "Synthetic Legacy", {"note": val("old")}, "draft")
    assert r.status_code == 201, r.text
    node = r.json()
    values_before = await _value_count(owner_db, env)
    patch = {"display_name": "Synthetic Renamed", "properties": {"note": val("new")}}

    for mode in ("active", None):
        body = patch if mode is None else {**patch, "mode": mode}
        r = await env.patch(node["id"], body, node["version"])
        assert r.status_code == 422, r.text
        assert r.json()["errors"] == [
            {"loc": ["properties", "budget"], "code": "missing_required", "msg": BUDGET_MSG}
        ]
    got = (await env.get(node["id"])).json()
    assert got == node  # unchanged, same version
    assert await _value_count(owner_db, env) == values_before

    r = await env.patch(node["id"], {**patch, "mode": "draft"}, node["version"])
    assert r.status_code == 200, r.text
    saved = r.json()
    assert saved["version"] == node["version"] + 1
    assert saved["display_name"] == "Synthetic Renamed"
    assert saved["properties"]["note"]["value"] == "new"
    assert saved["is_draft"] is True
    assert saved["missing_required"] == ["budget"]


async def test_update_active_clearing_required_rejected(env: Env, project: dict[str, Any]) -> None:
    r = await _create(env, project["key"], "S", {"budget": val("10")}, "active")
    node = r.json()
    r = await env.patch(node["id"], {"properties": {"budget": None}, "mode": "active"}, 1)
    assert r.status_code == 422
    assert [e["code"] for e in r.json()["errors"]] == ["missing_required"]
    r = await env.patch(node["id"], {"properties": {"budget": None}, "mode": "draft"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is True and r.json()["missing_required"] == ["budget"]


async def test_complete_saved_as_draft_stays_draft(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    r = await _create(env, project["key"], "S", {"budget": val("10")}, "draft")
    assert r.status_code == 201, r.text
    node = r.json()
    assert node["is_draft"] is True and node["missing_required"] == []
    # An edit saved as draft keeps it a draft even though it is complete.
    r = await env.patch(node["id"], {"properties": {"note": val("x")}, "mode": "draft"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is True and r.json()["missing_required"] == []
    # Saving an active, complete node as draft (with no other change) makes it a draft.
    r = await _create(env, project["key"], "T", {"budget": val("10")}, "active")
    other = r.json()
    assert other["is_draft"] is False
    r = await env.patch(other["id"], {"mode": "draft"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is True and r.json()["version"] == 2
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.update_node' "
        "AND target_ids @> ARRAY[CAST(:id AS uuid)]",
        {"id": other["id"]},
        workspace_id=uuid.UUID(env.ws),
    )
    assert [a["field_keys"] for a in audit] == [["is_draft", "saved_as_draft"]]


async def test_saving_active_clears_draft(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    r = await _create(env, project["key"], "S", {"budget": val("10")}, "draft")
    node = r.json()
    # No property change, only the save mode: the draft flag clears and the version bumps.
    r = await env.patch(node["id"], {"mode": "active"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is False and r.json()["version"] == 2
    # Saving active again with nothing to change is a no-op (no version bump, no audit).
    r = await env.patch(node["id"], {"mode": "active"}, 2)
    assert r.status_code == 200 and r.json()["version"] == 2
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.update_node'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [a["field_keys"] for a in audit] == [["is_draft", "saved_as_draft"]]

    # A draft filled in and saved active becomes active in one write.
    r = await _create(env, project["key"], "T", {}, "draft")
    draft = r.json()
    r = await env.patch(draft["id"], {"properties": {"budget": val("5")}, "mode": "active"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is False and r.json()["missing_required"] == []


async def test_user_ref_former_member_retained(client: AsyncClient, env: Env) -> None:
    nt = await env.make_type(
        "Engagement",
        [{"label": "Lead", "datatype": "user_ref"}, {"label": "Note", "datatype": "short_text"}],
    )
    editor_id = str(env.editor.user_id)
    r = await env.create(nt["key"], "S", {"lead": val(editor_id)}, who="admin")
    assert r.status_code == 201, r.text
    node = r.json()
    assert "former_member" not in node["properties"]["lead"]

    r = await client.delete(f"{env.root}/members/{env.editor.user_id}", headers=env.admin.headers)
    assert r.status_code == 204, r.text

    got = (await env.get(node["id"])).json()
    assert got["properties"]["lead"]["value"] == editor_id
    assert got["properties"]["lead"]["former_member"] is True
    # No personal data beyond the stored ID is added to the value.
    assert set(got["properties"]["lead"]) == {
        "id",
        "state",
        "value",
        "version",
        "conformance",
        "former_member",
        "claim",
    }

    r = await env.create(nt["key"], "T", {"lead": val(editor_id)}, who="admin")
    assert r.status_code == 422
    assert [e["code"] for e in r.json()["errors"]] == ["not_a_member"]

    r = await env.patch(node["id"], {"properties": {"note": val("x")}}, node["version"], "admin")
    assert r.status_code == 200, r.text
    assert r.json()["properties"]["lead"]["former_member"] is True


async def test_user_ref_former_member_scoped_to_workspace(client: AsyncClient, env: Env) -> None:
    # The editor stays a member of another workspace; here they are still a former member.
    nt = await env.make_type("Engagement", [{"label": "Lead", "datatype": "user_ref"}])
    r = await env.create(nt["key"], "S", {"lead": val(str(env.editor.user_id))}, who="admin")
    node = r.json()
    await create_ws(client, env.editor)
    r = await client.delete(f"{env.root}/members/{env.editor.user_id}", headers=env.admin.headers)
    assert r.status_code == 204, r.text
    got = (await env.get(node["id"])).json()
    assert got["properties"]["lead"]["former_member"] is True


async def test_save_mode_parity_ai_category_unchanged(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    assert POLICY["graph.create_node"].ai_exposure == "direct_eligible"
    assert POLICY["graph.update_node"].ai_exposure == "direct_eligible"
    assert POLICY["graph.create_node"].required_role == "editor"
    assert CreateNode.model_fields["mode"].default == "active"
    assert UpdateNode.model_fields["mode"].default == "active"

    ws = uuid.UUID(env.ws)
    viewer = await create_test_session("viewer@synthetic.test")
    r = await env.client.post(
        f"{env.root}/members",
        json={"email": viewer.email, "role": "viewer", "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    for origin in ("manual", "ai"):
        ctx = WorkspaceContext(
            workspace_id=ws, user_id=env.editor.user_id, request_id="r-mode", origin=origin
        )
        # The same validation applies to both origins: active rejects, draft accepts.
        with pytest.raises(ValidationFailed) as exc:
            await dispatch(
                ctx, CreateNode(node_type_key=project["key"], display_name="S"), handle_create_node
            )
        assert exc.value.extra["errors"][0]["code"] == "missing_required"
        out = await dispatch(
            ctx,
            # A distinct name per origin: a second "S" would be a possible duplicate (G11).
            CreateNode(node_type_key=project["key"], display_name=f"S {origin}", mode="draft"),
            handle_create_node,
        )
        assert out.value.is_draft is True
        # Mode never changes authorization: a viewer is refused in either mode.
        vctx = ctx.model_copy(update={"user_id": viewer.user_id})
        for mode in ("active", "draft"):
            with pytest.raises(ForbiddenAction):
                await dispatch(
                    vctx,
                    CreateNode(node_type_key=project["key"], display_name="S", mode=mode),  # type: ignore[arg-type]
                    handle_create_node,
                )
    audit = await owner_db.fetch(
        "SELECT source FROM audit_event WHERE command = 'graph.create_node' ORDER BY occurred_at",
        workspace_id=ws,
    )
    assert [a["source"] for a in audit] == ["manual", "ai"]


async def _prop_def(env: Env, type_id: str, key: str) -> dict[str, Any]:
    types = (await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
    props = next(t for t in types if t["id"] == type_id)["properties"]
    return next(p for p in props if p["key"] == key)


async def test_explicit_draft_survives_required_flag_change(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    # Decision 1 / ruling R-a: the recompute is is_draft = saved_as_draft OR incomplete, both ways.
    r = await _create(env, project["key"], "Explicit", {"budget": val("1")}, "draft")
    explicit = r.json()
    assert explicit["saved_as_draft"] is True
    r = await _create(env, project["key"], "Implicit", {"budget": val("1")}, "active")
    implicit = r.json()
    assert implicit["saved_as_draft"] is False and implicit["is_draft"] is False

    note = await _prop_def(env, project["id"], "note")
    path = f"/node-types/{project['id']}/properties/{note['id']}"
    r = await env.admin_patch(path, {"required_for_complete": True}, note["version"])
    assert r.status_code == 200, r.text
    assert (await env.get(implicit["id"])).json()["is_draft"] is True  # incomplete now
    r = await env.admin_patch(path, {"required_for_complete": False}, r.json()["version"])
    assert r.status_code == 200, r.text

    got = (await env.get(implicit["id"])).json()
    assert got["is_draft"] is False and got["saved_as_draft"] is False  # back to active
    got = (await env.get(explicit["id"])).json()
    assert got["is_draft"] is True and got["saved_as_draft"] is True  # author's intent kept
    rows = await owner_db.fetch(
        "SELECT display_name, is_draft, saved_as_draft FROM node ORDER BY display_name",
        workspace_id=uuid.UUID(env.ws),
    )
    assert rows == [
        {"display_name": "Explicit", "is_draft": True, "saved_as_draft": True},
        {"display_name": "Implicit", "is_draft": False, "saved_as_draft": False},
    ]
    # Only an active save publishes the explicit draft.
    r = await env.patch(explicit["id"], {"mode": "active"}, explicit["version"])
    assert r.status_code == 200, r.text
    assert r.json()["is_draft"] is False and r.json()["saved_as_draft"] is False


async def test_draft_intent_change_alone_is_a_write(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    # An incomplete node that is a draft only because it is incomplete, saved as draft with no
    # other change: is_draft stays true, but the intent is recorded (version bump, audit key).
    r = await _create(env, project["key"], "S", {"budget": val("1")}, "active")
    node = r.json()
    r = await env.patch(node["id"], {"properties": {"budget": None}, "mode": "draft"}, 1)
    assert r.status_code == 200, r.text
    assert r.json()["saved_as_draft"] is True and r.json()["version"] == 2
    audit = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = 'graph.update_node'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [a["field_keys"] for a in audit] == [["budget", "is_draft", "saved_as_draft"]]


async def test_active_save_stale_if_match_conflicts(env: Env, project: dict[str, Any]) -> None:
    r = await _create(env, project["key"], "S", {"budget": val("1")}, "active")
    node = r.json()
    ok = await env.patch(node["id"], {"display_name": "First", "mode": "active"}, 1)
    assert ok.status_code == 200, ok.text
    stale = await env.patch(node["id"], {"display_name": "Second", "mode": "active"}, 1)
    assert stale.status_code == 409
    assert stale.json()["type"] == "version_conflict"
    assert stale.json()["current_version"] == 2
    # The version check precedes the missing-required check: a stale active save that would
    # also leave budget unknown is still a conflict, and nothing is written.
    stale = await env.patch(node["id"], {"properties": {"budget": None}, "mode": "active"}, 1)
    assert stale.status_code == 409
    got = (await env.get(node["id"])).json()
    assert got["display_name"] == "First" and got["properties"]["budget"]["value"] == "1"


async def test_active_save_audit_field_keys(
    env: Env, project: dict[str, Any], owner_db: OwnerDB
) -> None:
    r = await _create(env, project["key"], "S", {"budget": val("1")}, "active")
    node = r.json()
    r = await env.patch(
        node["id"],
        {"display_name": "Renamed", "properties": {"note": val("n")}, "mode": "active"},
        1,
    )
    assert r.status_code == 200, r.text
    rejected = await env.patch(node["id"], {"properties": {"budget": None}, "mode": "active"}, 2)
    assert rejected.status_code == 422
    audit = await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event WHERE command LIKE 'graph.%' "
        "ORDER BY occurred_at",
        workspace_id=uuid.UUID(env.ws),
    )
    # Keys only; the rejected active save writes no audit event; no draft flags on an
    # active-to-active save.
    assert [(a["command"], a["field_keys"]) for a in audit] == [
        ("graph.create_node", ["display_name", "budget"]),
        ("graph.update_node", ["display_name", "note"]),
    ]


async def test_missing_required_order_follows_display_order_not_creation(env: Env) -> None:
    # Reordering definitions changes the order of errors and of missing_required, identically in
    # the compiler (active-save errors) and fetch_node (display_order NULLS LAST, key).
    nt = await env.make_type("Initiative", PROJECT_PROPS)  # created Sponsor, ..., Budget
    budget = await _prop_def(env, nt["id"], "budget")
    sponsor = await _prop_def(env, nt["id"], "sponsor")
    base = f"/node-types/{nt['id']}/properties"
    r = await env.admin_patch(f"{base}/{budget['id']}", {"display_order": 0}, budget["version"])
    assert r.status_code == 200, r.text
    r = await env.admin_patch(f"{base}/{sponsor['id']}", {"display_order": 9}, sponsor["version"])
    assert r.status_code == 200, r.text
    r = await _create(env, nt["key"], "S", {}, "active")
    assert [e["loc"][1] for e in r.json()["errors"]] == ["budget", "sponsor"]
    r = await _create(env, nt["key"], "S", {}, "draft")
    assert r.json()["missing_required"] == ["budget", "sponsor"]
    assert (await env.get(r.json()["id"])).json()["missing_required"] == ["budget", "sponsor"]


async def test_node_list_carries_saved_as_draft(env: Env, project: dict[str, Any]) -> None:
    """Lists tell a record saved as a draft ("Draft") from one that is only incomplete."""
    saved = await _create(
        env, project["key"], "Synthetic Saved Draft", {"budget": val("5")}, "draft"
    )
    assert saved.status_code == 201, saved.text
    active = await _create(env, project["key"], "Synthetic Active", {"budget": val("5")}, "active")
    assert active.status_code == 201, active.text
    # A required property added after the active save makes that record incomplete.
    r = await env.admin_post(
        f"/node-types/{project['id']}/properties",
        {"label": "Sponsor", "datatype": "short_text", "required_for_complete": True},
    )
    assert r.status_code == 201, r.text
    r = await env.client.get(f"{env.root}/nodes", headers=env.editor.cookies)
    assert r.status_code == 200, r.text
    by_name = {n["display_name"]: n for n in r.json()["items"]}
    assert by_name["Synthetic Saved Draft"]["is_draft"] is True
    assert by_name["Synthetic Saved Draft"]["saved_as_draft"] is True
    assert by_name["Synthetic Active"]["is_draft"] is True  # incomplete, not saved as draft
    assert by_name["Synthetic Active"]["saved_as_draft"] is False
