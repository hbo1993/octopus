"""Relationship edit (correct in place) and delete (error correction) (G02), and nodes used as
the context of a relationship."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_relationship_rules import (
    Scene,
    _create,  # pyright: ignore[reportPrivateUsage]
    _months,  # pyright: ignore[reportPrivateUsage]
)
from tests.test_workspaces import create_ws


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    viewer = await create_test_session("viewer@synthetic.test")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


async def _patch(
    env: Env, rel: dict[str, Any], body: Any, *, version: int | None = None, who: str = "editor"
) -> Any:
    v = rel["version"] if version is None else version
    return await env.client.patch(
        f"{env.root}/relationships/{rel['id']}",
        json=body,
        headers={**getattr(env, who).headers, "If-Match": f'"{v}"'},
    )


async def _delete(
    env: Env,
    rel: dict[str, Any],
    body: Any = None,
    *,
    version: int | None = None,
    who: str = "editor",
) -> Any:
    v = rel["version"] if version is None else version
    return await env.client.post(
        f"{env.root}/relationships/{rel['id']}/delete",
        json=body,
        headers={**getattr(env, who).headers, "If-Match": f'"{v}"'},
    )


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT target_ids, field_keys FROM audit_event WHERE command = :c "
        "ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )


async def test_update_validity_and_context(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    mar_jun = _months("2026-03", "2026-06")
    r = await _patch(env, rel, {"validity": mar_jun})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["version"] == rel["version"] + 1 and out["validity"] == mar_jun
    assert out["context"]["id"] == s.edu  # omitted = kept
    r = await _patch(env, out, {"context_node_id": None})
    assert r.status_code == 200, r.text
    cleared = r.json()
    assert cleared["context"] is None and cleared["validity"] == mar_jun
    r = await _patch(env, cleared, {"context_node_id": s.other})
    assert r.status_code == 200 and r.json()["context"]["id"] == s.other
    moved = r.json()
    # no-op: same values, no version bump, no audit row
    r = await _patch(env, moved, {"validity": mar_jun, "context_node_id": s.other})
    assert r.status_code == 200 and r.json()["version"] == moved["version"]
    rows = await _audit(owner_db, env, "graph.update_relationship")
    assert [list(x["field_keys"]) for x in rows] == [
        ["validity"],
        ["context_node_id"],
        ["context_node_id"],
    ]
    assert all(list(x["target_ids"]) == [uuid.UUID(rel["id"])] for x in rows)
    for bad in ({"validity": None}, {}, {"source_id": s.pm}):
        r = await _patch(env, moved, bad)
        assert r.status_code == 422, (bad, r.text)
    r = await _patch(env, moved, {"context_node_id": s.director})
    assert r.status_code == 422 and r.json()["code"] == "context_not_allowed"
    archived = (await env.act(moved, "archive")).json()
    r = await _patch(env, archived, {"validity": mar_jun})
    assert r.status_code == 422 and r.json()["code"] == "relationship_archived"
    r = await _patch(env, archived, {"validity": mar_jun}, version=1)
    assert r.status_code == 409 and r.json()["type"] == "version_conflict"


async def test_update_reruns_rules(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Reports To", max_per_source=1, cardinality_scope="per_active_period")
    a = (await _create(env, rt, s.fde, s.pm, validity=_months("2026-01", "2026-03"))).json()
    b = (await _create(env, rt, s.fde, s.director, validity=_months("2026-04", "2026-06"))).json()
    r = await _patch(env, b, {"validity": _months("2026-03", "2026-06")})
    assert r.status_code == 422 and r.json()["code"] == "cardinality_violation"
    assert r.json()["conflicting_ids"] == [a["id"]]
    got = await env.client.get(f"{env.root}/relationships/{b['id']}", headers=env.viewer.cookies)
    assert got.json()["version"] == b["version"]
    assert got.json()["validity"] == _months("2026-04", "2026-06")
    # its own row never conflicts with itself
    r = await _patch(env, b, {"validity": _months("2026-04", "2026-07")})
    assert r.status_code == 200, r.text


async def test_delete_requires_confirmation(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Mentors")
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    for body in (None, {}, {"confirm": False}):
        r = await _delete(env, rel, body)
        assert r.status_code == 409, r.text
        assert r.json()["type"] == "confirmation_required"
        assert r.json()["code"] == "preview_required"
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    assert got.status_code == 200


async def test_delete_removes_relationship(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Mentors")
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    r = await _delete(env, rel, {"confirm": True}, version=rel["version"] + 1)
    assert r.status_code == 409 and r.json()["type"] == "version_conflict"
    r = await _delete(env, rel, {"confirm": True})
    assert r.status_code == 200, r.text
    assert r.json() == {"id": rel["id"]}
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    assert got.status_code == 404
    assert await env.node_rels(s.fde) == []
    rows = await _audit(owner_db, env, "graph.delete_relationship")
    assert rows == [{"target_ids": [uuid.UUID(rel["id"])], "field_keys": []}]
    # an archived relationship can be deleted too
    other = (await _create(env, rt, s.fde, s.director)).json()
    archived = (await env.act(other, "archive")).json()
    assert (await _delete(env, archived, {"confirm": True})).status_code == 200
    # deleting again: gone
    assert (await _delete(env, archived, {"confirm": True})).status_code == 404


async def test_delete_node_used_as_context_blocked(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    impact = await env.client.get(f"{env.root}/nodes/{s.edu}/impact", headers=env.viewer.cookies)
    assert impact.status_code == 200, impact.text
    assert impact.json()["context_relationship_count"] == 1
    assert impact.json()["relationship_count"] == 0
    r = await env.client.post(
        f"{env.root}/nodes/{s.edu}/delete",
        json={"confirm_fingerprint": impact.json()["fingerprint"]},
        headers={**env.editor.headers, "If-Match": f'"{impact.json()["version"]}"'},
    )
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "node_used_as_context"
    assert r.json()["conflicting_ids"] == [rel["id"]]
    got = await env.client.get(f"{env.root}/nodes/{s.edu}", headers=env.viewer.cookies)
    assert got.status_code == 200
    assert (
        await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    ).status_code == 200
    assert await _audit(owner_db, env, "graph.delete_node") == []
    # Once the context is changed, the node can be deleted.
    assert (await _patch(env, rel, {"context_node_id": None})).status_code == 200
    impact = await env.client.get(f"{env.root}/nodes/{s.edu}/impact", headers=env.viewer.cookies)
    assert impact.json()["context_relationship_count"] == 0
    r = await env.client.post(
        f"{env.root}/nodes/{s.edu}/delete",
        json={"confirm_fingerprint": impact.json()["fingerprint"]},
        headers={**env.editor.headers, "If-Match": f'"{impact.json()["version"]}"'},
    )
    assert r.status_code == 200, r.text


async def test_viewer_cannot_update_or_delete(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Mentors")
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    r = await _patch(env, rel, {"validity": _months("2026-03", "2026-06")}, who="viewer")
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    r = await _delete(env, rel, {"confirm": True}, who="viewer")
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    got = await env.client.get(f"{env.root}/relationships/{rel['id']}", headers=env.viewer.cookies)
    assert got.json()["version"] == rel["version"]


@pytest.mark.parametrize("who", ["editor", "admin"])
async def test_editor_and_admin_can_update_and_delete(env: Env, who: str) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Mentors")
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    r = await _patch(env, rel, {"validity": _months("2026-03", "2026-06")}, who=who)
    assert r.status_code == 200, r.text
    assert (await _delete(env, r.json(), {"confirm": True}, who=who)).status_code == 200


async def test_foreign_relationship_404_on_patch_and_delete(client: AsyncClient, env: Env) -> None:
    _, _, foreign = await _foreign_ws(client)
    texts: list[str] = []
    for rid in (foreign["rel"]["id"], str(uuid.uuid4())):
        fake = {"id": rid, "version": 1}
        r = await _patch(env, fake, {"validity": _months("2026-03", "2026-06")})
        assert r.status_code == 404
        texts.append(r.text)
        r = await _delete(env, fake, {"confirm": True})
        assert r.status_code == 404
        texts.append(r.text)
    assert len(set(texts)) == 1
    # a foreign context node is just as unknown
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm)).json()
    r = await _patch(env, rel, {"context_node_id": foreign["a"]["id"]})
    assert r.status_code == 404


async def test_unchanged_archived_context_survives_validity_patch(env: Env) -> None:
    """Archiving a context node keeps existing references; a dates-only correction keeps it too,
    while setting an archived node as a new context is refused."""
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    edu = (await env.client.get(f"{env.root}/nodes/{s.edu}", headers=env.viewer.cookies)).json()
    r = await env.client.post(
        f"{env.root}/nodes/{s.edu}/archive",
        headers={**env.editor.headers, "If-Match": f'"{edu["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await _patch(env, rel, {"validity": _months("2026-03", "2026-06")})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["context"]["id"] == s.edu and out["context"]["archived"] is True
    cleared = (await _patch(env, out, {"context_node_id": None})).json()
    r = await _patch(env, cleared, {"context_node_id": s.edu})
    assert r.status_code == 422 and r.json()["code"] == "node_archived"
