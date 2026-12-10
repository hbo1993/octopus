"""Claim dimensions on every claim kind, claim changes, reconfirm and filters (M1.6 Task 1:
G09, G12 reconfirm). Synthetic data only."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

DISPUTE_NOTE = "Org chart of Dec 2026 says otherwise"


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


class Scene:
    """A Person type with one ``title`` property, two people (one with a title) and a
    relationship between them."""

    def __init__(self, env: Env) -> None:
        self.env = env

    async def build(self) -> Scene:
        env = self.env
        self.nt = await env.node_type("Person")
        await env.admin_post(
            f"/node-types/{self.nt['id']}/properties", {"label": "Title", "datatype": "short_text"}
        )
        self.rt = await env.rel_type("Reports To")
        r = await env.client.post(
            f"{env.root}/nodes",
            json={
                "node_type_key": self.nt["key"],
                "display_name": "Demo PM",
                "properties": {"title": {"state": "value", "value": "Programme lead"}},
            },
            headers=env.editor.headers,
        )
        assert r.status_code == 201, r.text
        self.pm = r.json()
        self.fde = await env.node(self.nt["key"], "Demo FDE")
        r = await env.create(self.rt["key"], self.fde["id"], self.pm["id"])
        assert r.status_code == 201, r.text
        self.rel = r.json()
        return self

    async def node(self, node_id: str) -> dict[str, Any]:
        r = await self.env.client.get(
            f"{self.env.root}/nodes/{node_id}", headers=self.env.viewer.cookies
        )
        assert r.status_code == 200, r.text
        return r.json()

    async def relationship(self, rel_id: str) -> dict[str, Any]:
        r = await self.env.client.get(
            f"{self.env.root}/relationships/{rel_id}", headers=self.env.viewer.cookies
        )
        assert r.status_code == 200, r.text
        return r.json()

    async def value(self) -> tuple[dict[str, Any], dict[str, Any]]:
        """(the PM's title value, the PM node)."""
        pm = await self.node(self.pm["id"])
        return pm["properties"]["title"], pm


async def _patch_claim(
    env: Env, kind: str, claim_id: str, version: int, body: Any, who: str = "editor"
) -> Any:
    return await env.client.patch(
        f"{env.root}/claims/{kind}/{claim_id}",
        json=body,
        headers={**getattr(env, who).headers, "If-Match": f'"{version}"'},
    )


async def _reconfirm(env: Env, kind: str, claim_id: str, version: int, who: str = "editor") -> Any:
    return await env.client.post(
        f"{env.root}/claims/{kind}/{claim_id}/reconfirm",
        headers={**getattr(env, who).headers, "If-Match": f'"{version}"'},
    )


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT target_ids, field_keys, to_jsonb(a)::text AS raw FROM audit_event a "
        "WHERE command = :c ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )


async def _history(owner_db: OwnerDB, env: Env) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT node_id, relationship_id, property_value_id, change, field_keys, prior, note, "
        "target_version, created_by FROM claim_history ORDER BY created_at, id",
        workspace_id=uuid.UUID(env.ws),
    )


async def _db_now(owner_db: OwnerDB) -> datetime:
    [row] = await owner_db.fetch("SELECT clock_timestamp() AS t")
    t: datetime = row["t"]
    return t


def _assert_default_claim(claim: dict[str, Any], name: str) -> None:
    assert claim["claim_type"] == "fact"
    assert claim["verification"] == "unverified"
    assert claim["origin"] == "manual"
    assert claim["lifecycle"] == "active"
    assert claim["last_confirmed_at"] is None
    assert claim["asserted_by_name"] == name


async def test_claim_shape_on_every_kind(env: Env) -> None:
    s = await Scene(env).build()
    pm = await s.node(s.pm["id"])
    _assert_default_claim(pm["claim"], "Synthetic Editor")
    _assert_default_claim(pm["properties"]["title"]["claim"], "Synthetic Editor")
    rel = await s.relationship(s.rel["id"])
    _assert_default_claim(rel["claim"], "Synthetic Editor")
    rels = await env.node_rels(s.pm["id"])
    assert len(rels) == 1
    _assert_default_claim(rels[0]["claim"], "Synthetic Editor")
    r = await env.client.get(
        f"{env.root}/nodes",
        params={"type": s.nt["key"], "with_properties": "true"},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 200, r.text
    items = {i["display_name"]: i for i in r.json()["items"]}
    for item in items.values():
        _assert_default_claim(item["claim"], "Synthetic Editor")
        for value in item["properties"].values():
            _assert_default_claim(value["claim"], "Synthetic Editor")
    assert items["Demo PM"]["properties"]["title"]["claim"]["distribution"] == "standard"


async def test_create_with_claim(env: Env) -> None:
    s = await Scene(env).build()
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.nt["key"],
            "display_name": "Demo Sponsor",
            "claim": {"claim_type": "proposal"},
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text
    claim = r.json()["claim"]
    assert claim["claim_type"] == "proposal" and claim["verification"] == "unverified"
    r = await env.client.post(
        f"{env.root}/relationships",
        json={
            "relationship_type_key": s.rt["key"],
            "source_id": r.json()["id"],
            "target_id": s.pm["id"],
            "claim": {"claim_type": "assumption", "verification": "verified"},
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text
    claim = r.json()["claim"]
    assert claim["claim_type"] == "assumption" and claim["verification"] == "verified"
    again = await s.relationship(r.json()["id"])
    assert again["claim"] == claim


async def test_assessment_rejected_everywhere(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    before = await _audit_count(owner_db, env)
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.nt["key"],
            "display_name": "Demo Assessed",
            "claim": {"claim_type": "assessment"},
        },
        headers=env.editor.headers,
    )
    _assert_assessment(r)
    r = await env.client.post(
        f"{env.root}/relationships",
        json={
            "relationship_type_key": s.rt["key"],
            "source_id": s.pm["id"],
            "target_id": s.fde["id"],
            "claim": {"claim_type": "assessment"},
        },
        headers=env.editor.headers,
    )
    _assert_assessment(r)
    value, pm = await s.value()
    r = await _patch_claim(
        env, "property_value", value["id"], pm["version"], {"claim_type": "assessment"}
    )
    _assert_assessment(r)
    assert await _audit_count(owner_db, env) == before
    after, pm_after = await s.value()
    assert after == value and pm_after["version"] == pm["version"]
    names = await owner_db.fetch(
        "SELECT display_name FROM node ORDER BY display_name", workspace_id=uuid.UUID(env.ws)
    )
    assert [n["display_name"] for n in names] == ["Demo FDE", "Demo PM"]
    assert len(await env.node_rels(s.pm["id"])) == 1
    # The DB CHECK stays the backstop, even for the owner role.
    with pytest.raises(DBAPIError, match="check constraint"):
        async with owner_db.connect(uuid.UUID(env.ws), env.editor.user_id) as conn:
            await conn.execute(
                text(
                    "INSERT INTO relationship (workspace_id, relationship_type_id, source_id, "
                    "target_id, claim_type, asserted_by, created_by, updated_by) VALUES "
                    "(:ws, :rt, :s, :t, 'assessment', :u, :u, :u)"
                ),
                {
                    "ws": uuid.UUID(env.ws),
                    "rt": uuid.UUID(s.rt["id"]),
                    "s": uuid.UUID(s.pm["id"]),
                    "t": uuid.UUID(s.fde["id"]),
                    "u": env.editor.user_id,
                },
            )


def _assert_assessment(r: Any) -> None:
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "assessment_not_allowed"
    assert body["errors"][0]["loc"][-1] == "claim_type"
    assert body["errors"][0]["code"] == "assessment_not_allowed"


async def _audit_count(owner_db: OwnerDB, env: Env) -> int:
    [row] = await owner_db.fetch(
        "SELECT count(*) AS n FROM audit_event", workspace_id=uuid.UUID(env.ws)
    )
    return int(row["n"])


async def test_update_claim_each_kind(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    cases = [
        ("node", s.fde["id"], s.fde["version"], s.fde["id"]),
        ("relationship", s.rel["id"], s.rel["version"], s.rel["id"]),
        ("property_value", value["id"], pm["version"], pm["id"]),
    ]
    for kind, claim_id, version, _owner in cases:
        r = await _patch_claim(env, kind, claim_id, version, {"verification": "verified"})
        assert r.status_code == 200, (kind, r.text)
        out = r.json()
        assert out["claim"]["verification"] == "verified"
        assert out["claim"]["claim_type"] == "fact"
        assert out["owner_version"] == version + 1
    # The owners' versions moved too (If-Match is the owner's version).
    assert (await s.node(s.fde["id"]))["version"] == s.fde["version"] + 1
    assert (await s.relationship(s.rel["id"]))["version"] == s.rel["version"] + 1
    value_after, pm_after = await s.value()
    assert pm_after["version"] == pm["version"] + 1
    assert value_after["id"] == value["id"]  # changed in place, not superseded
    assert value_after["version"] == value["version"] + 1
    assert value_after["claim"]["verification"] == "verified"
    rows = await _audit(owner_db, env, "graph.update_claim")
    assert [list(r["field_keys"]) for r in rows] == [["verification"]] * 3
    assert [list(r["target_ids"]) for r in rows] == [[uuid.UUID(c[1])] for c in cases]
    history = await _history(owner_db, env)
    assert len(history) == 3
    arcs = [
        ("node_id", s.fde["id"]),
        ("relationship_id", s.rel["id"]),
        ("property_value_id", value["id"]),
    ]
    for row, (arc, claim_id) in zip(history, arcs, strict=True):
        assert row[arc] == uuid.UUID(claim_id)
        assert sum(row[a] is not None for a, _ in arcs) == 1
        assert row["change"] == "dimension_change"
        assert row["prior"] == {"verification": "unverified"}
        assert list(row["field_keys"]) == ["verification"]
        assert row["note"] is None
        assert row["created_by"] == env.editor.user_id
    assert [h["target_version"] for h in history] == [
        s.fde["version"],
        s.rel["version"],
        value["version"],
    ]


async def test_dispute_requires_note(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    for body in ({"verification": "disputed"}, {"verification": "disputed", "note": "   "}):
        r = await _patch_claim(env, "property_value", value["id"], pm["version"], body)
        assert r.status_code == 422, r.text
        if "note" not in body:
            assert r.json()["code"] == "note_required"
            assert r.json()["errors"] == [
                {"loc": ["body", "note"], "code": "note_required", "msg": "Give a reason."}
            ]
    r = await _patch_claim(
        env,
        "property_value",
        value["id"],
        pm["version"],
        {"verification": "disputed", "note": DISPUTE_NOTE},
    )
    assert r.status_code == 200, r.text
    assert r.json()["claim"]["verification"] == "disputed"
    [row] = await _history(owner_db, env)
    assert row["note"] == DISPUTE_NOTE
    assert row["prior"] == {"verification": "unverified"}
    [audit] = await _audit(owner_db, env, "graph.update_claim")
    assert list(audit["field_keys"]) == ["note", "verification"]
    assert DISPUTE_NOTE not in audit["raw"]
    assert "Org chart" not in audit["raw"]


async def test_update_claim_noop_writes_nothing(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await _patch_claim(
        env,
        "property_value",
        value["id"],
        pm["version"],
        {"claim_type": "fact", "verification": "unverified", "note": "Same as before"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["owner_version"] == pm["version"]
    r = await _patch_claim(env, "node", s.fde["id"], s.fde["version"], {"claim_type": "fact"})
    assert r.status_code == 200 and r.json()["owner_version"] == s.fde["version"]
    assert await _audit(owner_db, env, "graph.update_claim") == []
    assert await _history(owner_db, env) == []
    # At least one dimension is required; unknown fields are rejected.
    for body in ({}, {"note": "Only a note"}, {"lifecycle": "archived"}, {"origin": "import"}):
        r = await _patch_claim(env, "node", s.fde["id"], s.fde["version"], body)
        assert r.status_code == 422, (body, r.text)


async def test_update_claim_on_stale_or_superseded_value(env: Env) -> None:
    """Review Focus 3: someone else superseded the value since the page was read."""
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await env.client.patch(
        f"{env.root}/nodes/{pm['id']}",
        json={"properties": {"title": {"state": "value", "value": "Delivery lead"}}},
        headers={**env.admin.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    fresh = r.json()
    r = await _patch_claim(
        env, "property_value", value["id"], pm["version"], {"verification": "verified"}
    )
    assert r.status_code == 409, r.text
    assert r.json()["type"] == "version_conflict"
    r = await _patch_claim(
        env, "property_value", value["id"], fresh["version"], {"verification": "verified"}
    )
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "claim_not_current"
    r = await _reconfirm(env, "property_value", value["id"], fresh["version"])
    assert r.status_code == 422 and r.json()["code"] == "claim_not_current"
    current, pm_now = await s.value()
    assert pm_now["version"] == fresh["version"]
    assert current["claim"]["verification"] == "unverified"
    # A cleared (archived) value is not current either.
    r = await env.client.patch(
        f"{env.root}/nodes/{pm['id']}",
        json={"properties": {"title": None}},
        headers={**env.admin.headers, "If-Match": f'"{fresh["version"]}"'},
    )
    assert r.status_code == 200, r.text
    cleared = r.json()
    r = await _patch_claim(
        env,
        "property_value",
        current["id"],
        cleared["version"],
        {"verification": "verified"},
    )
    assert r.status_code == 422 and r.json()["code"] == "claim_not_current"


async def test_update_claim_archived_targets(env: Env) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await env.client.post(
        f"{env.root}/nodes/{pm['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    archived = r.json()
    for kind, claim_id in (("node", pm["id"]), ("property_value", value["id"])):
        r = await _patch_claim(
            env, kind, claim_id, archived["version"], {"verification": "verified"}
        )
        assert r.status_code == 422 and r.json()["code"] == "node_archived", (kind, r.text)
        r = await _reconfirm(env, kind, claim_id, archived["version"])
        assert r.status_code == 422 and r.json()["code"] == "node_archived", (kind, r.text)
    rel = await s.relationship(s.rel["id"])  # archived by the cascade
    assert rel["lifecycle"] == "archived"
    r = await _patch_claim(
        env, "relationship", rel["id"], rel["version"], {"claim_type": "proposal"}
    )
    assert r.status_code == 422 and r.json()["code"] == "relationship_archived"
    r = await _reconfirm(env, "relationship", rel["id"], rel["version"])
    assert r.status_code == 422 and r.json()["code"] == "relationship_archived"


async def test_reconfirm(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    # The window comes from the database clock (it stamps now()), not the test host's.
    start = await _db_now(owner_db)
    cases = [
        ("node", s.fde["id"], s.fde["version"]),
        ("relationship", s.rel["id"], s.rel["version"]),
        ("property_value", value["id"], pm["version"]),
    ]
    for kind, claim_id, version in cases:
        r = await _reconfirm(env, kind, claim_id, version)
        assert r.status_code == 200, (kind, r.text)
        out = r.json()
        assert out["owner_version"] == version + 1
        confirmed = datetime.fromisoformat(out["claim"]["last_confirmed_at"])
        assert start <= confirmed <= await _db_now(owner_db)
    value_after, _ = await s.value()
    assert value_after["claim"]["last_confirmed_at"] is not None
    rows = await _audit(owner_db, env, "graph.reconfirm_claim")
    assert [list(r["field_keys"]) for r in rows] == [["last_confirmed_at"]] * 3
    assert [list(r["target_ids"]) for r in rows] == [[uuid.UUID(c[1])] for c in cases]
    assert await _history(owner_db, env) == []
    r = await _reconfirm(env, "node", s.fde["id"], s.fde["version"])
    assert r.status_code == 409 and r.json()["type"] == "version_conflict"


async def test_reconfirm_refuses_disputed_claims(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    cases = [
        ("node", s.fde["id"], s.fde["version"]),
        ("relationship", s.rel["id"], s.rel["version"]),
        ("property_value", value["id"], pm["version"]),
    ]
    for kind, claim_id, version in cases:
        disputed = await _patch_claim(
            env, kind, claim_id, version, {"verification": "disputed", "note": DISPUTE_NOTE}
        )
        assert disputed.status_code == 200, (kind, disputed.text)
        owner_version = disputed.json()["owner_version"]
        refused = await _reconfirm(env, kind, claim_id, owner_version)
        assert refused.status_code == 422 and refused.json()["code"] == "claim_disputed", (
            kind,
            refused.text,
        )
        # A refused attempt leaves the owner version and confirmation timestamp untouched.
        verified = await _patch_claim(
            env, kind, claim_id, owner_version, {"verification": "verified"}
        )
        assert verified.status_code == 200, (kind, verified.text)
        assert verified.json()["claim"]["last_confirmed_at"] is None

    assert await _audit(owner_db, env, "graph.reconfirm_claim") == []


async def test_superseding_value_keeps_claim_type_resets_verification(env: Env) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await _patch_claim(
        env,
        "property_value",
        value["id"],
        pm["version"],
        {"claim_type": "proposal", "verification": "verified"},
    )
    assert r.status_code == 200, r.text
    r = await _reconfirm(env, "property_value", value["id"], r.json()["owner_version"])
    assert r.status_code == 200, r.text
    r = await env.client.patch(
        f"{env.root}/nodes/{pm['id']}",
        json={"properties": {"title": {"state": "value", "value": "Delivery lead"}}},
        headers={**env.editor.headers, "If-Match": f'"{r.json()["owner_version"]}"'},
    )
    assert r.status_code == 200, r.text
    new = r.json()["properties"]["title"]
    assert new["id"] != value["id"]
    assert new["claim"]["claim_type"] == "proposal"
    assert new["claim"]["verification"] == "unverified"
    assert new["claim"]["last_confirmed_at"] is None


async def test_node_list_claim_filters(env: Env) -> None:
    s = await Scene(env).build()
    sponsor = (
        await env.client.post(
            f"{env.root}/nodes",
            json={
                "node_type_key": s.nt["key"],
                "display_name": "Demo Sponsor",
                "claim": {"claim_type": "proposal"},
                "distribution": "internal_only",
            },
            headers=env.editor.headers,
        )
    ).json()
    r = await _patch_claim(
        env,
        "node",
        s.fde["id"],
        s.fde["version"],
        {"verification": "disputed", "note": DISPUTE_NOTE},
    )
    assert r.status_code == 200, r.text

    async def names(**params: str) -> list[str]:
        r = await env.client.get(f"{env.root}/nodes", params=params, headers=env.viewer.cookies)
        assert r.status_code == 200, r.text
        return [i["display_name"] for i in r.json()["items"]]

    assert await names(verification="disputed") == ["Demo FDE"]
    assert await names(claim_type="proposal") == ["Demo Sponsor"]
    assert await names(origin="manual") == ["Demo FDE", "Demo PM", "Demo Sponsor"]
    assert await names(origin="import") == []
    assert await names(distribution="internal_only") == ["Demo Sponsor"]
    assert await names(distribution="standard", claim_type="fact") == ["Demo FDE", "Demo PM"]
    assert await names(verification="unverified", type=s.nt["key"]) == ["Demo PM", "Demo Sponsor"]
    assert sponsor["claim"]["distribution"] == "internal_only"
    for param in ("verification", "claim_type", "origin", "distribution"):
        r = await env.client.get(
            f"{env.root}/nodes", params={param: "bogus"}, headers=env.viewer.cookies
        )
        assert r.status_code == 422, (param, r.text)


async def test_viewer_cannot_change_claims(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await _patch_claim(
        env, "property_value", value["id"], pm["version"], {"verification": "verified"}, "viewer"
    )
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    r = await _reconfirm(env, "node", pm["id"], pm["version"], "viewer")
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"
    got, pm_now = await s.value()
    assert got["claim"]["verification"] == "unverified"
    assert pm_now["claim"]["claim_type"] == "fact"
    assert await _history(owner_db, env) == []


async def test_claim_routes_hide_foreign_ids(env: Env, client: AsyncClient) -> None:
    """Review Focus 4: workspace B's claims through workspace A's routes are not found."""
    await Scene(env).build()
    other, ws_b, foreign = await _foreign_ws(client)
    foreign_value_ids: list[str] = []
    type_id = foreign["a"]["type"]["id"]
    r = await client.post(
        f"/api/v1/workspaces/{ws_b}/node-types/{type_id}/properties",
        json={"label": "Title", "datatype": "short_text"},
        headers=other.headers,
    )
    assert r.status_code == 201, r.text
    r = await client.patch(
        f"/api/v1/workspaces/{ws_b}/nodes/{foreign['a']['id']}",
        json={"properties": {"title": {"state": "value", "value": "Foreign title"}}},
        headers={**other.headers, "If-Match": f'"{foreign["a"]["version"]}"'},
    )
    assert r.status_code == 200, r.text
    foreign_value_ids.append(r.json()["properties"]["title"]["id"])

    async def both(kind: str, claim_id: str) -> list[Any]:
        return [
            await _patch_claim(env, kind, claim_id, 1, {"verification": "verified"}),
            await _reconfirm(env, kind, claim_id, 1),
        ]

    missing = await both("node", str(uuid.uuid4()))
    for resp in missing:
        assert resp.status_code == 404, resp.text
    for kind, claim_id in (
        ("node", foreign["a"]["id"]),
        ("relationship", foreign["rel"]["id"]),
        ("property_value", foreign_value_ids[0]),
        ("relationship", str(uuid.uuid4())),
        ("property_value", str(uuid.uuid4())),
    ):
        for resp, ref in zip(await both(kind, claim_id), missing, strict=True):
            assert resp.status_code == 404, (kind, resp.text)
            assert resp.json() == ref.json()
    for resp in await both("badge_assignment", str(uuid.uuid4())):
        assert resp.status_code == 422, resp.text
    # Nothing changed in workspace B.
    r = await client.get(
        f"/api/v1/workspaces/{ws_b}/nodes/{foreign['a']['id']}", headers=other.cookies
    )
    assert r.json()["claim"]["verification"] == "unverified"
    assert r.json()["properties"]["title"]["claim"]["verification"] == "unverified"


async def test_history_cascades_with_its_claim(env: Env, owner_db: OwnerDB) -> None:
    """History rows go with their claim through the SECURITY DEFINER delete functions."""
    s = await Scene(env).build()
    value, pm = await s.value()
    r = await _patch_claim(
        env, "relationship", s.rel["id"], s.rel["version"], {"claim_type": "proposal"}
    )
    assert r.status_code == 200, r.text
    r = await _patch_claim(
        env, "property_value", value["id"], pm["version"], {"verification": "verified"}
    )
    assert r.status_code == 200, r.text
    assert len(await _history(owner_db, env)) == 2
    r = await env.client.post(
        f"{env.root}/relationships/{s.rel['id']}/delete",
        json={"confirm": True},
        headers={**env.editor.headers, "If-Match": f'"{s.rel["version"] + 1}"'},
    )
    assert r.status_code == 200, r.text
    assert [h["property_value_id"] for h in await _history(owner_db, env)] == [
        uuid.UUID(value["id"])
    ]
    impact = await env.client.get(f"{env.root}/nodes/{pm['id']}/impact", headers=env.editor.cookies)
    r = await env.client.post(
        f"{env.root}/nodes/{pm['id']}/delete",
        json={"confirm_fingerprint": impact.json()["fingerprint"]},
        headers={**env.editor.headers, "If-Match": f'"{impact.json()["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert await _history(owner_db, env) == []
