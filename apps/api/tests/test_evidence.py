"""Evidence on nodes, relationships and property values (M1.6 Task 2: E01). Synthetic data only."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB, forged_context
from tests.test_claims import Scene
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

TITLE = "Steering committee 3"
BODY = "Sponsor confirmed the reporting line in the meeting."
REFERENCE = "https://example.test/minutes/sc3"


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


def _evidence(target: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "target": target,
        "source_type": "meeting_record",
        "title": TITLE,
        "observed_on": "2026-11-20",
        **extra,
    }


async def _attach(env: Env, body: dict[str, Any], who: str = "editor") -> Any:
    return await env.client.post(
        f"{env.root}/evidence", json=body, headers=getattr(env, who).headers
    )


async def _list(env: Env, kind: str, owner_id: str, who: str = "viewer") -> Any:
    return await env.client.get(
        f"{env.root}/{kind}/{owner_id}/evidence", headers=getattr(env, who).cookies
    )


async def _audit(owner_db: OwnerDB, env: Env) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT target_ids, field_keys, to_jsonb(a)::text AS raw FROM audit_event a "
        "WHERE command = 'graph.attach_evidence' ORDER BY occurred_at, id",
        workspace_id=uuid.UUID(env.ws),
    )


async def _impact(env: Env, node_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/nodes/{node_id}/impact", headers=env.editor.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _delete_node(env: Env, impact: dict[str, Any]) -> Any:
    return await env.client.post(
        f"{env.root}/nodes/{impact['node_id']}/delete",
        json={"confirm_fingerprint": impact["fingerprint"]},
        headers={**env.editor.headers, "If-Match": f'"{impact["version"]}"'},
    )


async def _count(owner_db: OwnerDB, env: Env, table: str) -> int:
    [row] = await owner_db.fetch(
        f"SELECT count(*) AS n FROM {table}",
        workspace_id=uuid.UUID(env.ws),
    )
    n: int = row["n"]
    return n


async def test_attach_to_each_kind(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    cases = [
        ({"kind": "node", "id": s.pm["id"]}, "nodes", s.pm["id"], None),
        ({"kind": "relationship", "id": s.rel["id"]}, "relationships", s.rel["id"], None),
        ({"kind": "property_value", "id": value["id"]}, "nodes", s.pm["id"], "title"),
    ]
    for target, owner_kind, owner_id, prop_key in cases:
        r = await _attach(env, _evidence(target))
        assert r.status_code == 201, r.text
        out = r.json()
        assert out["author"]["display_name"] == "Synthetic Editor"
        assert out["source_type"] == "meeting_record"
        assert out["title"] == TITLE and out["observed_on"] == "2026-11-20"
        assert out["body"] is None and out["reference"] is None
        assert out["target"] == {
            "kind": target["kind"],
            "id": target["id"],
            "property_key": prop_key,
            "lifecycle": "active",
        }
        r = await _list(env, owner_kind, owner_id)
        assert r.status_code == 200, r.text
        listed = {i["id"]: i for i in r.json()["items"]}
        assert listed[out["id"]] == out
        assert r.json()["truncated"] is False
        [audit] = (await _audit(owner_db, env))[-1:]
        assert audit["field_keys"] == ["evidence"]
        assert audit["target_ids"] == [
            uuid.UUID(target["id"]),
            uuid.UUID(out["id"]),
            uuid.UUID(out["link_id"]),
        ]
        assert TITLE not in audit["raw"] and "Steering" not in audit["raw"]
    # Each claim counts its own evidence; attaching never bumps the owner's version.
    pm_now = await s.node(s.pm["id"])
    assert pm_now["version"] == pm["version"]
    assert pm_now["claim"]["evidence_count"] == 1
    assert pm_now["properties"]["title"]["claim"]["evidence_count"] == 1
    rel_now = await s.relationship(s.rel["id"])
    assert rel_now["version"] == s.rel["version"]
    assert rel_now["claim"]["evidence_count"] == 1
    [listed_rel] = await env.node_rels(s.pm["id"])
    assert listed_rel["claim"]["evidence_count"] == 1
    fde = await s.node(s.fde["id"])
    assert fde["claim"]["evidence_count"] == 0
    # The node's list holds its own and its values' items, newest first.
    r = await _list(env, "nodes", s.pm["id"])
    assert [i["target"]["kind"] for i in r.json()["items"]] == ["property_value", "node"]


async def test_evidence_validation(env: Env) -> None:
    s = await Scene(env).build()
    node_target = {"kind": "node", "id": s.pm["id"]}
    r = await _attach(env, {"target": node_target, "source_type": "note"})
    assert r.status_code == 422 and r.json()["code"] == "evidence_empty", r.text
    r = await _attach(env, _evidence(node_target, source_type="rumour"))
    assert r.status_code == 422, r.text
    r = await _attach(env, _evidence(node_target, title="Bad\u0007title"))
    assert r.status_code == 422, r.text
    assert r.json()["errors"][0]["code"] == "invalid_characters"
    r = await _attach(env, _evidence(node_target, body="x" * 20_001))
    assert r.status_code == 422, r.text
    r = await _attach(env, _evidence(node_target, body="Line one\nLine two\tTabbed"))
    assert r.status_code == 201, r.text
    for reference in ("javascript:alert(1)", "example.test/doc"):
        r = await _attach(env, _evidence(node_target, source_type="link", reference=reference))
        assert r.status_code == 422 and r.json()["code"] == "invalid_url", r.text
    r = await _attach(env, _evidence(node_target, source_type="link", reference=REFERENCE))
    assert r.status_code == 201, r.text
    r = await _attach(env, _evidence({"kind": "badge_assignment", "id": s.pm["id"]}))
    assert r.status_code == 422, r.text
    # A superseded value is not current.
    value, pm = await s.value()
    r = await env.client.patch(
        f"{env.root}/nodes/{s.pm['id']}",
        json={"properties": {"title": {"state": "value", "value": "Programme director"}}},
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await _attach(env, _evidence({"kind": "property_value", "id": value["id"]}))
    assert r.status_code == 422 and r.json()["code"] == "claim_not_current", r.text
    # An archived node (and its values) is read-only.
    pm = await s.node(s.pm["id"])
    r = await env.client.post(
        f"{env.root}/nodes/{s.pm['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    for target in (node_target, {"kind": "property_value", "id": pm["properties"]["title"]["id"]}):
        r = await _attach(env, _evidence(target))
        assert r.status_code == 422 and r.json()["code"] == "node_archived", r.text


async def test_evidence_on_previous_value_stays_listed(env: Env) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await _attach(env, _evidence({"kind": "property_value", "id": value["id"]}))
    assert r.status_code == 201, r.text
    evidence_id = r.json()["id"]
    r = await env.client.patch(
        f"{env.root}/nodes/{s.pm['id']}",
        json={"properties": {"title": {"state": "value", "value": "Programme director"}}},
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert r.json()["properties"]["title"]["claim"]["evidence_count"] == 0
    r = await _list(env, "nodes", s.pm["id"])
    [item] = r.json()["items"]
    assert item["id"] == evidence_id
    assert item["target"]["lifecycle"] == "superseded"
    assert item["target"]["id"] == value["id"]
    assert item["target"]["property_key"] == "title"


async def test_evidence_distribution_default(env: Env) -> None:
    s = await Scene(env).build()
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.nt["key"],
            "display_name": "Demo Internal",
            "distribution": "internal_only",
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text
    internal = r.json()
    r = await _attach(env, _evidence({"kind": "node", "id": internal["id"]}))
    assert r.status_code == 201 and r.json()["distribution"] == "internal_only", r.text
    r = await _attach(env, _evidence({"kind": "node", "id": s.pm["id"]}))
    assert r.status_code == 201 and r.json()["distribution"] == "standard", r.text
    r = await _attach(
        env, _evidence({"kind": "node", "id": internal["id"]}, distribution="standard")
    )
    assert r.status_code == 201 and r.json()["distribution"] == "standard", r.text
    r = await _attach(
        env, _evidence({"kind": "node", "id": s.pm["id"]}, distribution="internal_only")
    )
    assert r.status_code == 201 and r.json()["distribution"] == "internal_only", r.text


async def test_delete_preview_stale_after_attach(env: Env, owner_db: OwnerDB) -> None:
    """Review Focus 2: evidence attached between the preview and the confirm."""
    s = await Scene(env).build()
    value, _pm = await s.value()
    before = await _impact(env, s.pm["id"])
    assert before["evidence_count"] == 0 and before["evidence"] == []
    r = await _attach(env, _evidence({"kind": "property_value", "id": value["id"]}))
    assert r.status_code == 201, r.text
    evidence = r.json()
    r = await _delete_node(env, before)
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "confirmation_required" and r.json()["code"] == "preview_stale"
    assert await _count(owner_db, env, "evidence") == 1
    assert (await s.node(s.pm["id"]))["id"] == s.pm["id"]
    fresh = await _impact(env, s.pm["id"])
    assert fresh["version"] == before["version"]
    assert fresh["fingerprint"] != before["fingerprint"]
    assert fresh["evidence_count"] == 1
    assert fresh["evidence"] == [
        {
            "id": evidence["id"],
            "source_type": "meeting_record",
            "title": TITLE,
            "target": evidence["target"],
        }
    ]
    r = await _delete_node(env, fresh)
    assert r.status_code == 200, r.text
    assert await _count(owner_db, env, "evidence") == 0
    assert await _count(owner_db, env, "evidence_link") == 0


async def test_delete_removes_orphan_evidence_only(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, _pm = await s.value()
    ids: dict[str, str] = {}
    for name, target in (
        ("node", {"kind": "node", "id": s.pm["id"]}),
        ("value", {"kind": "property_value", "id": value["id"]}),
        ("rel", {"kind": "relationship", "id": s.rel["id"]}),
        ("shared", {"kind": "node", "id": s.pm["id"]}),
    ):
        r = await _attach(env, _evidence(target, title=f"Synthetic {name}"))
        assert r.status_code == 201, r.text
        ids[name] = r.json()["id"]
    ws = uuid.UUID(env.ws)
    async with owner_db.connect(ws, env.editor.user_id) as conn:
        await conn.execute(
            text(
                "INSERT INTO evidence_link (workspace_id, evidence_id, node_id, created_by) "
                "VALUES (:ws, :e, :n, :u)"
            ),
            {"ws": ws, "e": ids["shared"], "n": s.fde["id"], "u": env.editor.user_id},
        )
    # Deleting the relationship removes its own evidence only.
    r = await env.client.post(
        f"{env.root}/relationships/{s.rel['id']}/delete",
        json={"confirm": True},
        headers={**env.editor.headers, "If-Match": f'"{s.rel["version"]}"'},
    )
    assert r.status_code == 200, r.text

    async def remaining() -> set[str]:
        rows = await owner_db.fetch("SELECT id FROM evidence", workspace_id=ws)
        return {str(r["id"]) for r in rows}

    assert await remaining() == {ids["node"], ids["value"], ids["shared"]}
    impact = await _impact(env, s.pm["id"])
    assert impact["evidence_count"] == 3
    r = await _delete_node(env, impact)
    assert r.status_code == 200, r.text
    assert await remaining() == {ids["shared"]}
    links = await owner_db.fetch("SELECT node_id FROM evidence_link", workspace_id=ws)
    assert links == [{"node_id": uuid.UUID(s.fde["id"])}]
    # 0013 property kept: a viewer's own app-role session cannot call the function.
    with pytest.raises(DBAPIError, match="editor role required"):
        async with forged_context(ws, env.viewer.user_id) as conn:
            await conn.execute(text("SELECT octopus_delete_node(:n)"), {"n": s.fde["id"]})
    with pytest.raises(DBAPIError, match="editor role required"):
        async with forged_context(ws, env.viewer.user_id) as conn:
            await conn.execute(text("SELECT octopus_delete_relationship(:r)"), {"r": uuid.uuid4()})
    assert await remaining() == {ids["shared"]}


async def test_evidence_routes_hide_foreign_ids(env: Env, client: AsyncClient) -> None:
    """Review Focus 4: workspace B's targets through workspace A's routes are not found."""
    await Scene(env).build()
    other, ws_b, foreign = await _foreign_ws(client)
    missing_post = await _attach(env, _evidence({"kind": "node", "id": str(uuid.uuid4())}))
    assert missing_post.status_code == 404, missing_post.text
    for kind in ("node", "relationship"):
        fid = foreign["a"]["id"] if kind == "node" else foreign["rel"]["id"]
        r = await _attach(env, _evidence({"kind": kind, "id": fid}))
        assert r.status_code == 404 and r.json() == missing_post.json(), r.text
    for path, fid in (("nodes", foreign["a"]["id"]), ("relationships", foreign["rel"]["id"])):
        missing = await _list(env, path, str(uuid.uuid4()))
        assert missing.status_code == 404, missing.text
        r = await _list(env, path, fid)
        assert r.status_code == 404 and r.json() == missing.json(), r.text
    # Nothing was attached in workspace B.
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/nodes/{foreign['a']['id']}/evidence", headers=other.cookies
    )
    assert r.status_code == 200 and r.json()["items"] == []


async def test_viewer_reads_but_cannot_attach(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    r = await _attach(env, _evidence({"kind": "node", "id": s.pm["id"]}), who="viewer")
    assert r.status_code == 403, r.text
    assert await _count(owner_db, env, "evidence") == 0
    r = await _list(env, "nodes", s.pm["id"], who="viewer")
    assert r.status_code == 200 and r.json() == {"items": [], "truncated": False}
    r = await _list(env, "relationships", s.rel["id"], who="viewer")
    assert r.status_code == 200 and r.json() == {"items": [], "truncated": False}
