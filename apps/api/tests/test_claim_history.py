"""Supersede history for nodes, relationships and property values (M1.6 Task 4: G12).
Synthetic data only."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_claims import Scene as ClaimScene
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_relationship_rules import (
    Scene,
    _create,  # pyright: ignore[reportPrivateUsage]
)
from tests.test_workspaces import create_ws

MAR = {"date": "2026-03-01", "precision": "month"}
APR = {"date": "2026-04-01", "precision": "month"}


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test", "Synthetic Admin")
    editor = await create_test_session("editor@synthetic.test", "Synthetic Editor")
    viewer = await create_test_session("viewer@synthetic.test", "Synthetic Viewer")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


async def _history(env: Env, kind: str, owner_id: str, who: str = "viewer") -> dict[str, Any]:
    r = await env.client.get(
        f"{env.root}/{kind}/{owner_id}/history", headers=getattr(env, who).cookies
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _patch_rel(env: Env, rel: dict[str, Any], body: Any) -> dict[str, Any]:
    r = await env.client.patch(
        f"{env.root}/relationships/{rel['id']}",
        json=body,
        headers={**env.editor.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _patch_node(env: Env, node: dict[str, Any], body: Any) -> dict[str, Any]:
    r = await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json=body,
        headers={**env.editor.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _attach(env: Env, kind: str, target_id: str) -> None:
    r = await env.client.post(
        f"{env.root}/evidence",
        json={
            "target": {"kind": kind, "id": target_id},
            "source_type": "meeting_record",
            "title": "Steering committee 3",
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text


async def test_relationship_edit_with_validity_is_superseded(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (
        await _create(env, rt, s.fde, s.pm, validity={"from": MAR, "to": {"status": "open"}})
    ).json()
    out = await _patch_rel(env, rel, {"validity": {"from": APR, "to": {"status": "open"}}})
    assert out["id"] == rel["id"]
    h = await _history(env, "relationships", rel["id"])
    [entry] = h["items"]
    assert entry["change"] == "superseded"
    assert entry["field_keys"] == ["validity"]
    assert entry["prior"]["validity"]["from"] == MAR
    assert entry["actor"]["id"] == str(env.editor.user_id)
    assert entry["target"] == {"kind": "relationship", "id": rel["id"], "property_key": None}
    assert h["truncated"] is False
    # Audit records keys only.
    [audit] = await owner_db.fetch(
        "SELECT field_keys, to_jsonb(a)::text AS raw FROM audit_event a "
        "WHERE command = 'graph.update_relationship'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert audit["field_keys"] == ["validity"] and "2026-03" not in audit["raw"]


async def test_relationship_edit_without_evidence_or_validity_is_corrected(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    await _patch_rel(env, rel, {"context_node_id": s.other})
    h = await _history(env, "relationships", rel["id"])
    [entry] = h["items"]
    assert entry["change"] == "corrected"
    assert entry["prior"] == {"context_node_id": s.edu}
    assert h["names"][s.edu] == "Education Ontology"


async def test_relationship_with_evidence_is_superseded(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    await _attach(env, "relationship", rel["id"])
    await _patch_rel(env, rel, {"context_node_id": s.other})
    [entry] = (await _history(env, "relationships", rel["id"]))["items"]
    assert entry["change"] == "superseded"


async def test_end_writes_ended_entry(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    r = await env.client.post(
        f"{env.root}/relationships/{rel['id']}/end",
        json={"valid_to": {"date": "2026-06-30", "precision": "day"}},
        headers={**env.editor.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert r.status_code == 200, r.text
    [entry] = (await _history(env, "relationships", rel["id"]))["items"]
    assert entry["change"] == "ended"
    assert entry["prior"]["validity"]["to"] == {"status": "open"}


async def test_node_rename_history(env: Env) -> None:
    s = await ClaimScene(env).build()
    await _attach(env, "node", s.pm["id"])
    await _patch_node(env, s.pm, {"display_name": "Demo Programme Manager"})
    [entry] = (await _history(env, "nodes", s.pm["id"]))["items"]
    assert entry["change"] == "superseded"
    assert entry["prior"] == {"display_name": "Demo PM"}
    assert entry["field_keys"] == ["display_name"]
    await _patch_node(env, s.fde, {"display_name": "Demo FDE B"})
    [entry] = (await _history(env, "nodes", s.fde["id"]))["items"]
    assert entry["change"] == "corrected"
    assert entry["prior"] == {"display_name": "Demo FDE"}


async def test_value_supersede_chain(env: Env) -> None:
    s = await ClaimScene(env).build()
    a, pm = await s.value()
    pm = await _patch_node(env, pm, {"properties": {"title": {"state": "value", "value": "B"}}})
    b = pm["properties"]["title"]
    pm = await _patch_node(env, pm, {"properties": {"title": {"state": "value", "value": "C"}}})
    c = pm["properties"]["title"]
    items = (await _history(env, "nodes", s.pm["id"]))["items"]
    assert [i["change"] for i in items] == ["superseded", "superseded"]
    assert [i["target"]["id"] for i in items] == [b["id"], a["id"]]
    assert [i["successor_id"] for i in items] == [c["id"], b["id"]]
    assert [i["prior"]["value"] for i in items] == ["B", "Programme lead"]
    assert items[0]["prior"] == {"state": "value", "value": "B"}
    assert items[0]["target"]["property_key"] == "title"
    assert items[0]["field_keys"] == ["title"]
    await _patch_node(env, pm, {"properties": {"title": None}})
    items = (await _history(env, "nodes", s.pm["id"]))["items"]
    assert items[0]["change"] == "cleared"
    assert items[0]["successor_id"] is None
    assert items[0]["prior"] == {"state": "value", "value": "C"}
    assert len(items) == 3


async def test_dimension_changes_in_history(env: Env) -> None:
    s = await ClaimScene(env).build()
    r = await env.client.patch(
        f"{env.root}/claims/relationship/{s.rel['id']}",
        json={"verification": "disputed", "note": "Org chart says otherwise"},
        headers={**env.editor.headers, "If-Match": f'"{s.rel["version"]}"'},
    )
    assert r.status_code == 200, r.text
    [entry] = (await _history(env, "relationships", s.rel["id"]))["items"]
    assert entry["change"] == "dimension_change"
    assert entry["prior"] == {"verification": "unverified"}
    assert entry["note"] == "Org chart says otherwise"
    # A value's dimension change shows on its node's history, with the property key.
    value, pm = await s.value()
    r = await env.client.patch(
        f"{env.root}/claims/property_value/{value['id']}",
        json={"verification": "verified"},
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    [entry] = (await _history(env, "nodes", s.pm["id"]))["items"]
    assert entry["target"] == {"kind": "property_value", "id": value["id"], "property_key": "title"}


async def test_history_is_member_readable_and_isolated(env: Env) -> None:
    s = await ClaimScene(env).build()
    for who in ("viewer", "editor", "admin"):
        assert (await _history(env, "nodes", s.pm["id"], who))["items"] == []
        assert (await _history(env, "relationships", s.rel["id"], who))["items"] == []


async def test_history_routes_hide_foreign_ids(env: Env, client: AsyncClient) -> None:
    _, _, foreign = await _foreign_ws(client)
    cases = [
        ("nodes", foreign["a"]["id"]),
        ("relationships", foreign["rel"]["id"]),
        ("nodes", str(uuid.uuid4())),
        ("relationships", str(uuid.uuid4())),
    ]
    bodies = []
    for kind, fid in cases:
        r = await env.client.get(f"{env.root}/{kind}/{fid}/history", headers=env.viewer.cookies)
        assert r.status_code == 404, r.text
        bodies.append({k: v for k, v in r.json().items() if k != "instance"})
    assert all(b == bodies[0] for b in bodies)


async def test_history_cascades_on_delete(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    rel = await _patch_rel(env, rel, {"context_node_id": s.other})
    r = await env.client.post(
        f"{env.root}/relationships/{rel['id']}/delete",
        json={"confirm": True},
        headers={**env.editor.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert r.status_code == 200, r.text
    [row] = await owner_db.fetch(
        "SELECT count(*) AS n FROM claim_history WHERE relationship_id = :r",
        {"r": uuid.UUID(rel["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert row["n"] == 0


async def test_no_history_for_noop_edit(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    validity = {"from": MAR, "to": {"status": "open"}}
    rel = (await _create(env, rt, s.fde, s.pm, validity=validity)).json()
    out = await _patch_rel(env, rel, {"validity": validity})
    assert out["version"] == rel["version"]
    [row] = await owner_db.fetch(
        "SELECT count(*) AS n FROM claim_history", workspace_id=uuid.UUID(env.ws)
    )
    assert row["n"] == 0
