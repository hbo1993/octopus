"""Change Set primary journey, tenancy and application invariants on PostgreSQL."""

from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB, forged_context
from tests.test_workspaces import create_ws


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("proposal-admin@synthetic.test")
    editor = await create_test_session("proposal-editor@synthetic.test")
    viewer = await create_test_session("proposal-viewer@synthetic.test")
    ws = await create_ws(client, admin)
    result = Env(client, admin, editor, viewer, ws)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        await result.admin_post(
            "/members", {"email": user.email, "role": role, "reason": "Synthetic proposal test"}
        )
    return result


def _new_node(key: str, name: str, **options: Any) -> dict[str, Any]:
    return {
        "action": "create_node",
        "id": str(uuid4()),
        "node": {"node_type_key": key, "display_name": name, **options},
    }


def _existing(node: dict[str, Any]) -> dict[str, Any]:
    return {"kind": "node", "id": node["id"], "version": node["version"]}


def _temp(item: dict[str, Any]) -> dict[str, Any]:
    return {"kind": "temporary", "id": item["id"]}


def _link(key: str, source: dict[str, Any], target: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "action": "create_relationship",
        "id": str(uuid4()),
        "relationship_type_key": key,
        "source": source,
        "target": target,
        **extra,
    }


def _payload(items: list[dict[str, Any]]) -> dict[str, Any]:
    return {"title": "Synthetic engagement proposal", "items": items}


async def _stage(env: Env, items: list[dict[str, Any]]) -> dict[str, Any]:
    response = await env.client.post(
        f"{env.root}/change-sets", headers=env.editor.headers, json=_payload(items)
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _apply(env: Env, draft: dict[str, Any], *approved: dict[str, Any]) -> Any:
    return await env.client.post(
        f"{env.root}/change-sets/{draft['id']}/apply",
        headers=env.admin.headers,
        json={"fingerprint": draft["fingerprint"], "approve": [item["id"] for item in approved]},
    )


async def _undo(env: Env, applied: dict[str, Any]) -> Any:
    return await env.client.post(
        f"{env.root}/change-sets/{applied['id']}/undo",
        headers=env.admin.headers,
        json={"fingerprint": applied["undo_fingerprint"]},
    )


async def test_review_and_concurrent_apply_then_undo(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    rt = await env.rel_type()
    existing = await env.node(person["key"], "Existing Person")
    creation = _new_node(person["key"], "Synthetic new person")
    relationship = _link(rt["key"], _temp(creation), _existing(existing))
    draft = await _stage(env, [relationship, creation])
    assert draft["labels"]["nodes"] == {existing["id"]: existing["display_name"]}
    responses = await asyncio.gather(
        *[_apply(env, draft, creation, relationship) for _ in range(2)]
    )
    assert all(response.status_code == 200 for response in responses), [r.text for r in responses]
    applied = responses[0].json()
    assert responses[1].json() == applied
    assert applied["application"]["applied"] == [creation["id"], relationship["id"]]
    assert applied["reviewed_by"] == str(env.admin.user_id)
    assert applied["proposed_by"] == str(env.editor.user_id)
    effects = applied["application"]["effects"]
    node_id, rel_id = [effect["id"] for effect in effects]
    for path, row_id in (("nodes", node_id), ("relationships", rel_id)):
        result = await env.client.get(f"{env.root}/{path}/{row_id}", headers=env.viewer.cookies)
        assert result.status_code == 200, result.text

    audits = await owner_db.fetch(
        "SELECT approver_id FROM audit_event WHERE command = 'graph.create_relationship'",
        workspace_id=UUID(env.ws),
    )
    assert [audit["approver_id"] for audit in audits] == [env.admin.user_id]
    first, replay = await asyncio.gather(_undo(env, applied), _undo(env, applied))
    assert first.status_code == replay.status_code == 200, (first.text, replay.text)
    assert first.json() == replay.json()
    assert first.json()["reverts_id"] == applied["id"]
    assert await env.node_rels(existing["id"]) == []
    node = await env.client.get(f"{env.root}/nodes/{node_id}", headers=env.viewer.cookies)
    assert node.json()["lifecycle"] == "archived"


async def test_rejected_dependency_and_atomic_failure(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    rt = await env.rel_type()
    node = _new_node(person["key"], "Will roll back")
    loop = _link(rt["key"], _temp(node), _temp(node))
    draft = await _stage(env, [node, loop])
    failed = await _apply(env, draft, node, loop)
    assert failed.status_code == 422, failed.text
    assert failed.json()["code"] == "self_loop_not_allowed"
    assert failed.json()["item_id"] == loop["id"]
    graph = await env.client.get(f"{env.root}/nodes", headers=env.viewer.cookies)
    assert graph.json()["items"] == []
    audits = await owner_db.fetch(
        "SELECT id FROM audit_event WHERE command IN ('graph.create_node', 'change_set.apply')",
        workspace_id=UUID(env.ws),
    )
    assert audits == []
    blocked = await _apply(env, draft, loop)
    assert blocked.status_code == 200, blocked.text
    assert blocked.json()["status"] == "rejected"
    assert blocked.json()["application"]["blocked"] == [loop["id"]]


async def test_stale_approval_and_roles(env: Env) -> None:
    person = await env.node_type("Person")
    item = _new_node(person["key"], "First name")
    draft = await _stage(env, [item])
    url = f"{env.root}/change-sets/{draft['id']}"
    apply_body = {"fingerprint": draft["fingerprint"], "approve": [item["id"]]}
    edit_body = {"fingerprint": draft["fingerprint"], "items": [item]}
    assert (await env.client.get(url, headers=env.viewer.cookies)).status_code == 200
    assert (
        await env.client.post(
            f"{env.root}/change-sets", headers=env.viewer.headers, json=_payload([item])
        )
    ).status_code == 403
    assert (
        await env.client.patch(url, headers=env.viewer.headers, json=edit_body)
    ).status_code == 403
    assert (
        await env.client.post(
            f"{url}/apply",
            headers=env.viewer.headers,
            json=apply_body,
        )
    ).status_code == 403
    assert (
        await env.client.post(
            f"{url}/undo",
            headers=env.viewer.headers,
            json={"fingerprint": draft["fingerprint"]},
        )
    ).status_code == 403
    foreign = await create_test_session("outside@synthetic.test")
    foreign_ws = await create_ws(env.client, foreign, "Foreign proposal workspace")
    foreign_url = f"/api/v1/workspaces/{foreign_ws}/change-sets/{draft['id']}"
    assert (await env.client.get(foreign_url, headers=foreign.cookies)).status_code == 404
    assert (
        await env.client.post(
            f"{foreign_url}/apply",
            headers=foreign.headers,
            json=apply_body,
        )
    ).status_code == 404
    async with forged_context(UUID(foreign_ws), foreign.user_id) as conn:
        from sqlalchemy import text

        rows = (await conn.execute(text("SELECT id FROM change_set"))).all()
        assert rows == []
    item["node"]["display_name"] = "Edited name"
    changed = await env.client.patch(url, headers=env.editor.headers, json=edit_body)
    assert changed.status_code == 200, changed.text
    assert changed.json()["fingerprint"] != draft["fingerprint"]
    assert (await _apply(env, draft, item)).status_code == 409
    applied = await _apply(env, changed.json(), item)
    assert applied.status_code == 200, applied.text


async def test_undo_refuses_later_relationship_without_partial_changes(env: Env) -> None:
    person = await env.node_type("Person")
    rt = await env.rel_type()
    external = await env.node(person["key"], "Later collaborator")
    item = _new_node(person["key"], "New lead")
    relation = _link(rt["key"], _temp(item), _existing(external))
    draft = await _stage(env, [item, relation])
    result = await _apply(env, draft, item, relation)
    assert result.status_code == 200, result.text
    applied = result.json()
    node, edge = applied["application"]["effects"]
    response = await env.create(rt["key"], external["id"], node["id"])
    assert response.status_code == 201, response.text
    undo = await _undo(env, applied)
    assert undo.status_code == 409, undo.text
    for rel in (edge, response.json()):
        response = await env.client.get(
            f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies
        )
        assert response.json()["lifecycle"] == "active"


async def test_proposal_validates_json(env: Env) -> None:
    person = await env.node_type("Person")
    await env.admin_post(
        f"/node-types/{person['id']}/properties",
        {"label": "Private note", "datatype": "short_text"},
    )
    bad = _new_node(
        person["key"],
        "Example",
        properties={
            "private_note": {"state": "value", "value": "\u0000"},
        },
    )
    response = await env.client.post(
        f"{env.root}/change-sets", headers=env.editor.headers, json=_payload([bad])
    )
    assert response.status_code == 422, response.text
    valid = _new_node(
        person["key"],
        "Example",
        properties={
            "private_note": {"state": "value", "value": "Synthetic note"},
        },
    )
    draft = await _stage(env, [valid])
    assert draft["status"] == "draft"


async def test_update_proposals_validate_current_labels_and_compensate(env: Env) -> None:
    person = await env.node_type("Person")
    edge_type = await env.rel_type()
    source = await env.node(person["key"], "Original name")
    target = await env.node(person["key"], "Other person")
    created = await env.create(edge_type["key"], source["id"], target["id"])
    assert created.status_code == 201, created.text
    edge = created.json()
    dates = {
        "action": "set_relationship_validity",
        "id": str(uuid4()),
        "relationship_id": edge["id"],
        "version": edge["version"],
        "validity": {
            "from": {"date": "2026-03-01", "precision": "month"},
            "to": {"status": "open"},
        },
    }
    original_dates = await _stage(env, [dates])
    assert original_dates["labels"]["relationship_validities"][edge["id"]] == edge["validity"]
    rename = {
        "action": "rename_node",
        "id": str(uuid4()),
        "node": _existing(source),
        "display_name": "Reviewed name",
    }
    rename_draft = await _stage(env, [rename])
    renamed = await _apply(env, rename_draft, rename)
    assert renamed.status_code == 200, renamed.text
    stale = await _apply(env, original_dates, dates)
    assert stale.status_code == 409, stale.text
    assert "label changed" in stale.json()["detail"]

    updated_dates = await _stage(env, [dates])
    edited = await _apply(env, updated_dates, dates)
    assert edited.status_code == 200, edited.text
    assert (await _undo(env, edited.json())).status_code == 200
    assert (await _undo(env, renamed.json())).status_code == 200
    restored_node = await env.client.get(
        f"{env.root}/nodes/{source['id']}", headers=env.viewer.cookies
    )
    restored_edge = await env.client.get(
        f"{env.root}/relationships/{edge['id']}", headers=env.viewer.cookies
    )
    assert restored_node.json()["display_name"] == "Original name"
    assert restored_edge.json()["validity"] == edge["validity"]


async def test_an_undated_event_is_named_when_refused_and_the_reviewer_can_date_it(
    env: Env,
) -> None:
    listed = await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)
    event = next(t for t in listed.json() if t["is_event"])  # built in
    item = _new_node(event["key"], "Steering review")
    draft = await _stage(env, [item])
    refused = await _apply(env, draft, item)
    assert refused.status_code == 422, refused.text
    assert refused.json()["item_id"] == item["id"]
    item["node"]["starts_on"] = "2027-04-15"
    url = f"{env.root}/change-sets/{draft['id']}"
    edited = await env.client.patch(
        url, headers=env.editor.headers, json={"fingerprint": draft["fingerprint"], "items": [item]}
    )
    assert edited.status_code == 200, edited.text
    applied = await _apply(env, edited.json(), item)
    assert applied.status_code == 200, applied.text
