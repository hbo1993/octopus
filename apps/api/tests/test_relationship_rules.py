"""Relationship rules (S08, G02): context node, cardinality with scope, duplicate policies, one
shared checker for create and restore, and the advisory locks that replace the 0007 index."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.graph.rules import anchor_key
from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB, race_on_anchor
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

UNKNOWN_OPEN = {"from": {"status": "unknown"}, "to": {"status": "open"}}


def _months(start: str, end: str) -> dict[str, Any]:
    return {
        "from": {"date": f"{start}-01", "precision": "month"},
        "to": {"date": f"{end}-01", "precision": "month"},
    }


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


class Scene:
    """Synthetic DGE-like people and projects (Appendix A names)."""

    def __init__(self, env: Env) -> None:
        self.env = env

    async def build(self) -> Scene:
        env = self.env
        self.person = await env.node_type("Person")
        self.project = await env.admin_post(
            "/node-types", {"label": "Project", "is_context_capable": True}
        )
        self.fde = (await env.node(self.person["key"], "Demo FDE A"))["id"]
        self.pm = (await env.node(self.person["key"], "Demo PM"))["id"]
        self.director = (await env.node(self.person["key"], "Demo Director"))["id"]
        self.edu = (await env.node(self.project["key"], "Education Ontology"))["id"]
        self.other = (await env.node(self.project["key"], "Other Project"))["id"]
        return self

    async def reports_to(self, **rules: Any) -> dict[str, Any]:
        body: dict[str, Any] = {
            "max_per_source": 1,
            "cardinality_scope": "per_context_node",
            "context_type_ids": [self.project["id"]],
            **rules,
        }
        return await self.env.rel_type("Reports To", **body)


async def _create(
    env: Env,
    rt: dict[str, Any],
    src: str,
    tgt: str,
    *,
    validity: Any = None,
    context: str | None = None,
) -> Any:
    body: dict[str, Any] = {"relationship_type_key": rt["key"], "source_id": src, "target_id": tgt}
    if validity is not None:
        body["validity"] = validity
    if context is not None:
        body["context_node_id"] = context
    return await env.client.post(f"{env.root}/relationships", json=body, headers=env.editor.headers)


async def _end(env: Env, rel: dict[str, Any], day: str) -> dict[str, Any]:
    r = await env.client.post(
        f"{env.root}/relationships/{rel['id']}/end",
        json={"valid_to": {"date": day, "precision": "day"}},
        headers={**env.editor.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _get(env: Env, rel_id: str) -> dict[str, Any]:
    r = await env.client.get(f"{env.root}/relationships/{rel_id}", headers=env.viewer.cookies)
    assert r.status_code == 200, r.text
    return r.json()


def _cardinality(r: Any, conflicting: list[str], scope: str, side: str = "source") -> None:
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["type"] == "validation_failed" and body["code"] == "cardinality_violation"
    assert sorted(body["conflicting_ids"]) == sorted(conflicting)
    assert body["scope"] == scope and body["side"] == side and body["max"] == 1


async def test_reports_to_per_context_node(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    first = await _create(env, rt, s.fde, s.pm, context=s.edu)
    assert first.status_code == 201, first.text
    out = first.json()
    assert out["context"]["id"] == s.edu
    assert out["context"]["display_name"] == "Education Ontology"
    assert out["possible_duplicate_ids"] == []
    r = await _create(env, rt, s.fde, s.director, context=s.edu)
    _cardinality(r, [out["id"]], "per_context_node")
    assert (await _create(env, rt, s.fde, s.director, context=s.other)).status_code == 201
    assert (await _create(env, rt, s.fde, s.director)).status_code == 201  # its own bucket
    rels = await env.node_rels(s.fde)
    assert sorted((x["context"] or {}).get("display_name", "-") for x in rels) == [
        "-",
        "Education Ontology",
        "Other Project",
    ]


async def test_per_active_period_allows_disjoint_periods(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Reports To", max_per_source=1, cardinality_scope="per_active_period")
    a = await _create(env, rt, s.fde, s.pm, validity=_months("2026-01", "2026-03"))
    b = await _create(env, rt, s.fde, s.director, validity=_months("2026-04", "2026-06"))
    assert a.status_code == 201 and b.status_code == 201, (a.text, b.text)
    r = await _create(env, rt, s.fde, s.edu, validity=_months("2026-03", "2026-05"))
    _cardinality(r, [a.json()["id"], b.json()["id"]], "per_active_period")


async def test_global_scope_counts_ended_relationships(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Reports To", max_per_source=1)  # scope global (default)
    first = (await _create(env, rt, s.fde, s.pm)).json()
    await _end(env, first, "2026-03-31")
    later = {"from": {"date": "2026-04-01", "precision": "day"}, "to": {"status": "open"}}
    r = await _create(env, rt, s.fde, s.director, validity=later)
    _cardinality(r, [first["id"]], "global")


async def test_max_per_target_reports_side_target(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Leads", max_per_target=1)
    first = (await _create(env, rt, s.pm, s.edu)).json()
    r = await _create(env, rt, s.director, s.edu)
    _cardinality(r, [first["id"]], "global", side="target")


async def test_rejoin_after_end_same_pair(env: Env) -> None:
    """Review Focus 3, now possible without the 0007 index: the person rejoins later."""
    s = await Scene(env).build()
    later = {"from": {"date": "2026-04-01", "precision": "day"}, "to": {"status": "open"}}
    for rules in (
        {"duplicate_policy": "reject_overlapping"},
        {"max_per_source": 1, "cardinality_scope": "per_active_period"},
    ):
        rt = await env.rel_type(f"Member {len(rules)}", **rules)
        first = (await _create(env, rt, s.fde, s.pm)).json()
        r = await _create(env, rt, s.fde, s.pm, validity=later)
        assert r.status_code == 422, r.text  # still overlapping while the first is open
        await _end(env, first, "2026-03-31")
        r = await _create(env, rt, s.fde, s.pm, validity=later)
        assert r.status_code == 201, (rules, r.text)
        rels = [x for x in await env.node_rels(s.fde) if x["relationship_type"]["id"] == rt["id"]]
        assert len(rels) == 2


async def test_unknown_bounds_count_as_overlapping(env: Env) -> None:
    """Review Focus 1: leaving dates unknown never dodges a rule."""
    s = await Scene(env).build()
    rt = await s.reports_to()
    dated = (
        await _create(env, rt, s.fde, s.pm, validity=_months("2026-03", "2026-06"), context=s.edu)
    ).json()
    r = await _create(env, rt, s.fde, s.director, validity=UNKNOWN_OPEN, context=s.edu)
    _cardinality(r, [dated["id"]], "per_context_node")
    leads = await env.rel_type("Leads", forward_label="leads", inverse_label="led by")
    assert leads["duplicate_policy"] == "flag_overlapping"
    row = (await _create(env, leads, s.pm, s.edu, validity=_months("2026-03", "2026-06"))).json()
    unknown_start = {
        "from": {"status": "unknown"},
        "to": {"date": "2026-02-01", "precision": "month"},
    }
    disjoint = await _create(env, leads, s.pm, s.edu, validity=unknown_start)
    assert disjoint.status_code == 201 and disjoint.json()["possible_duplicate_ids"] == []
    dup = await _create(env, leads, s.pm, s.edu, validity=UNKNOWN_OPEN)
    assert dup.status_code == 201, dup.text
    assert sorted(dup.json()["possible_duplicate_ids"]) == sorted(
        [row["id"], disjoint.json()["id"]]
    )
    assert dup.json()["id"] in (await _get(env, row["id"]))["possible_duplicate_ids"]


async def test_duplicate_policies(env: Env) -> None:
    s = await Scene(env).build()
    later = {"from": {"date": "2026-04-01", "precision": "day"}, "to": {"status": "open"}}

    reject = await env.rel_type("Mentors", duplicate_policy="reject_overlapping")
    first = (await _create(env, reject, s.fde, s.pm)).json()
    r = await _create(env, reject, s.fde, s.pm, validity=later)
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [first["id"]]
    # a different context is a different relationship
    ctx_type = await env.rel_type(
        "Advises", duplicate_policy="reject_overlapping", context_type_ids=[s.project["id"]]
    )
    assert (await _create(env, ctx_type, s.fde, s.pm, context=s.edu)).status_code == 201
    assert (await _create(env, ctx_type, s.fde, s.pm, context=s.other)).status_code == 201
    assert (await _create(env, ctx_type, s.fde, s.pm, context=s.edu)).status_code == 422

    flag = await env.rel_type("Supports", duplicate_policy="flag_overlapping")
    a = (await _create(env, flag, s.fde, s.pm)).json()
    b_resp = await _create(env, flag, s.fde, s.pm, validity=later)
    assert b_resp.status_code == 201, b_resp.text
    b = b_resp.json()
    assert b["possible_duplicate_ids"] == [a["id"]]
    assert (await _get(env, a["id"]))["possible_duplicate_ids"] == [b["id"]]
    listed = {x["id"]: x["possible_duplicate_ids"] for x in await env.node_rels(s.pm)}
    assert listed[a["id"]] == [b["id"]] and listed[b["id"]] == [a["id"]]
    await _end(env, a, "2026-03-31")  # now [.., 2026-03-31] and [2026-04-01, ..): disjoint
    assert (await _get(env, a["id"]))["possible_duplicate_ids"] == []
    assert (await _get(env, b["id"]))["possible_duplicate_ids"] == []

    allow = await env.rel_type("Knows", duplicate_policy="allow")
    assert (await _create(env, allow, s.fde, s.pm)).status_code == 201
    r = await _create(env, allow, s.fde, s.pm)
    assert r.status_code == 201 and r.json()["possible_duplicate_ids"] == []


async def test_symmetric_duplicate_either_direction(env: Env) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type(
        "Collaborates With",
        forward_label="collaborates with",
        inverse_label="collaborates with",
        is_symmetric=True,
        duplicate_policy="reject_overlapping",
    )
    first = (await _create(env, rt, s.fde, s.pm)).json()
    r = await _create(env, rt, s.pm, s.fde)
    assert r.status_code == 422 and r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [first["id"]]


async def test_context_rules(client: AsyncClient, env: Env) -> None:
    s = await Scene(env).build()
    plain = await env.rel_type("Mentors")
    rt = await s.reports_to()
    for rel_type, ctx in ((plain, s.edu), (rt, s.director)):
        r = await _create(env, rel_type, s.fde, s.pm, context=ctx)
        assert r.status_code == 422, r.text
        assert r.json()["code"] == "context_not_allowed"
        assert r.json()["errors"][0]["loc"] == ["body", "context_node_id"]
    archived = await env.node(s.project["key"], "Archived Project")
    r = await env.client.post(
        f"{env.root}/nodes/{archived['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{archived["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await _create(env, rt, s.fde, s.pm, context=archived["id"])
    assert r.status_code == 422 and r.json()["code"] == "node_archived"
    _, _, foreign = await _foreign_ws(client)
    for ctx in (foreign["a"]["id"], str(uuid.uuid4())):
        r = await _create(env, rt, s.fde, s.pm, context=ctx)
        assert r.status_code == 404 and r.json()["type"] == "not_found"


async def test_archived_context_node_is_kept_and_marked(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    rel = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    edu = (await env.client.get(f"{env.root}/nodes/{s.edu}", headers=env.viewer.cookies)).json()
    r = await env.client.post(
        f"{env.root}/nodes/{s.edu}/archive",
        headers={**env.editor.headers, "If-Match": f'"{edu["version"]}"'},
    )
    assert r.status_code == 200, r.text
    got = await _get(env, rel["id"])
    assert got["lifecycle"] == "active" and got["context"]["archived"] is True
    assert "archived" not in rel["context"]


async def test_restore_rechecks_rules(env: Env) -> None:
    s = await Scene(env).build()
    rt = await s.reports_to()
    first = (await _create(env, rt, s.fde, s.pm, context=s.edu)).json()
    archived = (await env.act(first, "archive")).json()
    second = (await _create(env, rt, s.fde, s.director, context=s.edu)).json()
    r = await env.act(archived, "restore")
    _cardinality(r, [second["id"]], "per_context_node")
    assert (await _get(env, first["id"]))["lifecycle"] == "archived"

    # The same rule through the restore_node cascade: nothing is restored.
    third = (await _create(env, rt, s.fde, s.pm, context=s.other)).json()
    pm = (await env.client.get(f"{env.root}/nodes/{s.pm}", headers=env.viewer.cookies)).json()
    r = await env.client.post(
        f"{env.root}/nodes/{s.pm}/archive",
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    pm = r.json()
    fourth = (await _create(env, rt, s.fde, s.director, context=s.other)).json()
    before = {
        x["id"]: (x["lifecycle"], x["version"])
        for x in await env.node_rels(s.fde, include_archived=True)
    }
    r = await env.client.post(
        f"{env.root}/nodes/{s.pm}/restore",
        headers={**env.editor.headers, "If-Match": f'"{pm["version"]}"'},
    )
    _cardinality(r, [fourth["id"]], "per_context_node")
    after_pm = (await env.client.get(f"{env.root}/nodes/{s.pm}", headers=env.viewer.cookies)).json()
    assert after_pm["lifecycle"] == "archived" and after_pm["version"] == pm["version"]
    after = {
        x["id"]: (x["lifecycle"], x["version"])
        for x in await env.node_rels(s.fde, include_archived=True)
    }
    assert after == before
    assert after[third["id"]][0] == "archived"


# Review Focus 4, deterministic (decision 8): a second connection holds the exact anchor key the
# checker locks, the create must be seen waiting on it, then a conflicting row is committed
# (releasing the lock); the create must see it. Without the advisory lock the create would not
# wait (and would answer 201 before the row exists), so these tests fail.


async def test_concurrent_cardinality_one_wins(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Reports To", max_per_source=1, cardinality_scope="per_active_period")
    r, other = await race_on_anchor(
        owner_db,
        env.ws,
        env.admin.user_id,
        anchor_key(env.ws, rt["id"], "src", s.fde),
        lambda: _create(env, rt, s.fde, s.pm),
        {"rt": rt["id"], "s": s.fde, "t": s.director},
    )
    _cardinality(r, [str(other)], "per_active_period")


async def test_concurrent_max_per_target_one_wins(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Leads", max_per_target=1)
    r, other = await race_on_anchor(
        owner_db,
        env.ws,
        env.admin.user_id,
        anchor_key(env.ws, rt["id"], "tgt", s.edu),
        lambda: _create(env, rt, s.director, s.edu),
        {"rt": rt["id"], "s": s.pm, "t": s.edu},
    )
    _cardinality(r, [str(other)], "global", side="target")


async def test_concurrent_reject_overlapping_one_wins(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    rt = await env.rel_type("Mentors", duplicate_policy="reject_overlapping")
    sym = await env.rel_type(
        "Peer",
        forward_label="peer of",
        inverse_label="peer of",
        is_symmetric=True,
        duplicate_policy="reject_overlapping",
    )
    low, high = sorted((s.fde, s.pm))
    for rel_type, (src, tgt), stored in (
        (rt, (s.fde, s.pm), (s.fde, s.pm)),
        (sym, (high, low), (low, high)),  # reverse direction; stored canonically
    ):
        r, other = await race_on_anchor(
            owner_db,
            env.ws,
            env.admin.user_id,
            anchor_key(env.ws, rel_type["id"], "pair", src, tgt),
            lambda rel_type=rel_type, src=src, tgt=tgt: _create(env, rel_type, src, tgt),
            {"rt": rel_type["id"], "s": stored[0], "t": stored[1]},
        )
        assert r.status_code == 422, r.text
        assert r.json()["code"] == "duplicate_relationship"
        assert r.json()["conflicting_ids"] == [str(other)]
        rels = [
            x for x in await env.node_rels(s.fde) if x["relationship_type"]["id"] == rel_type["id"]
        ]
        assert len(rels) == 1


async def test_concurrent_symmetric_reverse_direction_one_wins(env: Env, owner_db: OwnerDB) -> None:
    """b to a is created while a to b is committed: the pair key is direction-free."""
    s = await Scene(env).build()
    sym = await env.rel_type(
        "Peer",
        forward_label="peer of",
        inverse_label="peer of",
        is_symmetric=True,
        duplicate_policy="reject_overlapping",
    )
    a, b = sorted((s.fde, s.pm))
    r, other = await race_on_anchor(
        owner_db,
        env.ws,
        env.admin.user_id,
        anchor_key(env.ws, sym["id"], "pair", b, a),
        lambda: _create(env, sym, b, a),
        {"rt": sym["id"], "s": a, "t": b},
    )
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "duplicate_relationship"
    assert r.json()["conflicting_ids"] == [str(other)]
