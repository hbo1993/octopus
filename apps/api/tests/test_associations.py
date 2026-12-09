"""Association node types and participants (S07, plan M1.4 decision 10).

Participant roles bound to relationship types, create-with-participants through the shared rule
checker, the read-time incomplete flag, derived display names (no laundering) and the collapse
projection for the graph canvas. Synthetic Appendix A names only.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

PERIOD = {"from": {"date": "2026-03-01", "precision": "month"}}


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


async def _add_def(env: Env, type_id: str, body: dict[str, Any], who: str = "admin") -> Any:
    return await env.client.post(
        f"{env.root}/node-types/{type_id}/participants",
        json=body,
        headers=getattr(env, who).headers,
    )


def _err(r: Any, code: str, status: int = 422) -> dict[str, Any]:
    assert r.status_code == status, r.text
    body: dict[str, Any] = r.json()
    assert body.get("code") == code or any(e.get("code") == code for e in body.get("errors", [])), (
        body
    )
    return body


class Scene:
    """Person, Project and an Assignment association (Appendix A)."""

    def __init__(self, env: Env) -> None:
        self.env = env

    async def build(self, *, with_defs: bool = True) -> Scene:
        env = self.env
        self.person = await env.node_type("Person")
        self.project = await env.node_type("Project")
        self.assignment = await env.admin_post(
            "/node-types", {"label": "Assignment", "is_association": True}
        )
        await env.admin_post(
            f"/node-types/{self.assignment['id']}/properties",
            {
                "key": "role",
                "label": "Role",
                "datatype": "single_select",
                "options": [{"key": "fde", "label": "FDE"}, {"key": "pm", "label": "PM"}],
            },
        )
        await env.admin_post(
            f"/node-types/{self.assignment['id']}/properties",
            {"key": "allocation", "label": "Allocation", "datatype": "percentage"},
        )
        await env.admin_post(
            f"/node-types/{self.assignment['id']}/properties",
            {"key": "period", "label": "Period", "datatype": "date_range"},
        )
        self.assigned_person = await env.rel_type(
            "Assigned Person",
            forward_label="assigns",
            inverse_label="assigned through",
            source_type_ids=[self.assignment["id"]],
            target_type_ids=[self.person["id"]],
        )
        self.assigned_to = await env.rel_type(
            "Assigned To",
            forward_label="assigned to",
            inverse_label="has assignment",
            source_type_ids=[self.assignment["id"]],
            target_type_ids=[self.project["id"]],
        )
        if with_defs:
            r = await _add_def(
                env,
                self.assignment["id"],
                {
                    "role_key": "assignee",
                    "label": "Assignee",
                    "relationship_type_id": self.assigned_person["id"],
                    "display_slot": 1,
                },
            )
            assert r.status_code == 201, r.text
            r = await _add_def(
                env,
                self.assignment["id"],
                {
                    "role_key": "project",
                    "label": "Project",
                    "relationship_type_id": self.assigned_to["id"],
                    "display_slot": 2,
                },
            )
            assert r.status_code == 201, r.text
        self.fde = await env.node(self.person["key"], "Demo FDE A")
        self.edu = await env.node(self.project["key"], "Education Ontology")
        return self

    async def assign(self, participants: list[dict[str, str]], **extra: Any) -> Any:
        body: dict[str, Any] = {
            "node_type_key": self.assignment["key"],
            "participants": participants,
            **extra,
        }
        return await self.env.client.post(
            f"{self.env.root}/nodes", json=body, headers=self.env.editor.headers
        )

    def both(self) -> list[dict[str, str]]:
        return [
            {"role_key": "assignee", "node_id": self.fde["id"]},
            {"role_key": "project", "node_id": self.edu["id"]},
        ]


async def _audit(owner_db: OwnerDB, env: Env, command: str) -> list[dict[str, Any]]:
    return await owner_db.fetch(
        "SELECT target_ids, field_keys, row_to_json(audit_event)::text AS raw FROM audit_event "
        "WHERE command = :c ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )


# --- participant definitions --------------------------------------------------------------


async def test_participant_defs_validation(env: Env) -> None:
    s = await Scene(env).build(with_defs=False)
    aid = s.assignment["id"]
    good = {
        "role_key": "assignee",
        "label": "Assignee",
        "relationship_type_id": s.assigned_person["id"],
        "display_slot": 1,
    }
    # Not an association.
    _err(await _add_def(env, s.person["id"], good), "not_an_association")
    # Symmetric relationship type.
    peer = await env.rel_type(
        "Peer", forward_label="peers with", inverse_label="peers with", is_symmetric=True
    )
    _err(
        await _add_def(env, aid, {**good, "relationship_type_id": peer["id"]}),
        "participant_type_symmetric",
    )
    # A source that excludes the association type.
    reports = await env.rel_type(
        "Reports To", source_type_ids=[s.person["id"]], target_type_ids=[s.person["id"]]
    )
    _err(
        await _add_def(env, aid, {**good, "relationship_type_id": reports["id"]}),
        "participant_source_mismatch",
    )
    # A good one: 201 with the documented shape.
    r = await _add_def(env, aid, good)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["role_key"] == "assignee" and out["label"] == "Assignee"
    assert out["relationship_type"]["id"] == s.assigned_person["id"]
    assert out["required"] is True and out["display_slot"] == 1 and out["version"] == 1
    # Same display slot, same relationship type, same role key: 422.
    other_rt = await env.rel_type(
        "Assigned Again", forward_label="a", inverse_label="b", source_type_ids=[aid]
    )
    r = await _add_def(
        env,
        aid,
        {"role_key": "x", "label": "X", "relationship_type_id": other_rt["id"], "display_slot": 1},
    )
    assert r.status_code == 422, r.text
    r = await _add_def(
        env, aid, {"role_key": "y", "label": "Y", "relationship_type_id": s.assigned_person["id"]}
    )
    assert r.status_code == 422, r.text
    r = await _add_def(
        env, aid, {"role_key": "assignee", "label": "Z", "relationship_type_id": other_rt["id"]}
    )
    assert r.status_code == 422, r.text
    # The node type lists its participants.
    r = await env.client.get(f"{env.root}/node-types", headers=env.viewer.cookies)
    [nt] = [t for t in r.json() if t["id"] == aid]
    assert [p["role_key"] for p in nt["participants"]] == ["assignee"]
    # At most 20 per type (19 more fit, the 21st does not).
    for i in range(19):
        rt = await env.rel_type(f"Role {i}", forward_label="f", inverse_label="i")
        r = await _add_def(
            env, aid, {"role_key": f"r{i}", "label": f"R{i}", "relationship_type_id": rt["id"]}
        )
        assert r.status_code == 201, r.text
    rt = await env.rel_type("Role 21", forward_label="f", inverse_label="i")
    r = await _add_def(
        env, aid, {"role_key": "r21", "label": "R", "relationship_type_id": rt["id"]}
    )
    _err(r, "too_many_participants")


async def test_update_participant_def(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    r = await env.client.get(f"{env.root}/node-types", headers=env.viewer.cookies)
    [nt] = [t for t in r.json() if t["id"] == s.assignment["id"]]
    project = next(p for p in nt["participants"] if p["role_key"] == "project")
    url = f"{env.root}/node-types/{nt['id']}/participants/{project['id']}"
    # Slot 1 is taken by the assignee.
    r = await env.client.patch(
        url, json={"display_slot": 1}, headers={**env.admin.headers, "If-Match": '"1"'}
    )
    _err(r, "display_slot_taken")
    r = await env.client.patch(
        url,
        json={"label": "Engagement", "required": False, "display_slot": None},
        headers={**env.admin.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["label"] == "Engagement" and out["required"] is False
    assert out["display_slot"] is None and out["version"] == 2
    r = await env.client.patch(
        url, json={"label": "Again"}, headers={**env.admin.headers, "If-Match": '"1"'}
    )
    assert r.status_code == 409, r.text
    r = await env.client.patch(url, json={"role_key": "p"}, headers={**env.admin.headers})
    assert r.status_code == 422, r.text  # role_key is immutable (extra_forbidden)
    rows = await _audit(owner_db, env, "ontology.update_participant_def")
    assert rows[-1]["field_keys"] == ["label", "required", "display_slot"]
    assert "Engagement" not in rows[-1]["raw"]


async def test_unflag_association_with_participants_rejected(env: Env) -> None:
    s = await Scene(env).build()
    r = await env.client.patch(
        f"{env.root}/node-types/{s.assignment['id']}",
        json={"is_association": False},
        headers={**env.admin.headers, "If-Match": f'"{s.assignment["version"]}"'},
    )
    _err(r, "association_has_participants")


async def test_participant_routes_admin_only_and_isolated(
    env: Env, client: AsyncClient, owner_db: OwnerDB
) -> None:
    s = await Scene(env).build(with_defs=False)
    body = {
        "role_key": "assignee",
        "label": "Assignee",
        "relationship_type_id": s.assigned_person["id"],
    }
    for who in ("editor", "viewer"):
        r = await _add_def(env, s.assignment["id"], body, who)
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
    r = await _add_def(env, s.assignment["id"], body)
    assert r.status_code == 201, r.text
    created = r.json()
    r = await env.client.patch(
        f"{env.root}/node-types/{s.assignment['id']}/participants/{created['id']}",
        json={"label": "New"},
        headers={**env.editor.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 403, r.text
    # A foreign node type and a foreign relationship type are 404, identically.
    foreign_admin, foreign_ws, _ = await _foreign_ws(client)
    foreign_root = f"/api/v1/workspaces/{foreign_ws}"
    r = await client.post(
        f"{foreign_root}/node-types",
        json={"label": "Foreign Assignment", "is_association": True},
        headers=foreign_admin.headers,
    )
    foreign_type = r.json()
    r = await _add_def(env, foreign_type["id"], body)
    assert r.status_code == 404, r.text
    assert r.json()["type"] == "not_found"
    r = await _add_def(env, str(uuid.uuid4()), body)
    assert r.status_code == 404, r.text
    r = await client.post(
        f"{foreign_root}/relationship-types",
        json={"label": "Foreign Rel", "forward_label": "f", "inverse_label": "i"},
        headers=foreign_admin.headers,
    )
    r = await _add_def(
        env,
        s.assignment["id"],
        {"role_key": "x", "label": "X", "relationship_type_id": r.json()["id"]},
    )
    assert r.status_code == 404, r.text

    async def patch_participant(type_id: str, participant_id: str) -> Any:
        return await env.client.patch(
            f"{env.root}/node-types/{type_id}/participants/{participant_id}",
            json={"label": "New"},
            headers={**env.admin.headers, "If-Match": '"1"'},
        )

    random_id = await patch_participant(s.assignment["id"], str(uuid.uuid4()))
    assert random_id.status_code == 404, random_id.text
    # A participant of another workspace.
    r = await client.post(
        f"{foreign_root}/relationship-types",
        json={"label": "Foreign Link", "forward_label": "f", "inverse_label": "i"},
        headers=foreign_admin.headers,
    )
    r = await client.post(
        f"{foreign_root}/node-types/{foreign_type['id']}/participants",
        json={"role_key": "x", "label": "X", "relationship_type_id": r.json()["id"]},
        headers=foreign_admin.headers,
    )
    assert r.status_code == 201, r.text
    foreign_participant = await patch_participant(s.assignment["id"], r.json()["id"])
    assert foreign_participant.status_code == 404, foreign_participant.text
    assert foreign_participant.json() == random_id.json()
    # A participant of this workspace, addressed through another node type.
    other = await env.admin_post(
        "/node-types", {"label": "Other Assignment", "is_association": True}
    )
    mismatched = await patch_participant(other["id"], created["id"])
    assert mismatched.status_code == 404, mismatched.text
    assert mismatched.json() == random_id.json()


# --- create with participants ---------------------------------------------------------------


async def test_create_assignment_with_participants(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    r = await s.assign(
        s.both(),
        properties={
            "role": {"state": "value", "value": "fde"},
            "allocation": {"state": "value", "value": "50"},
            "period": {
                "state": "value",
                "value": {
                    "from": {"date": "2026-03-01", "precision": "month"},
                    "to": {"date": "2026-06-01", "precision": "month"},
                },
            },
        },
    )
    assert r.status_code == 201, r.text
    node = r.json()
    assert node["display_name"] == "Demo FDE A \u2013 Education Ontology"  # en dash
    assert node["distribution"] == "standard"
    assert node["missing_participants"] == []
    parts = {p["role_key"]: p for p in node["participants"]}
    assert parts["assignee"]["node"]["id"] == s.fde["id"]
    assert parts["assignee"]["label"] == "Assignee"
    assert parts["project"]["node"]["display_name"] == "Education Ontology"
    rels = await env.node_rels(node["id"])
    assert sorted(x["id"] for x in rels) == sorted(p["relationship_id"] for p in parts.values())
    assert all(x["direction"] == "outgoing" for x in rels)
    rows = await _audit(owner_db, env, "graph.create_node")
    row = rows[-1]
    assert sorted(map(str, row["target_ids"])) == sorted(
        [node["id"], *(p["relationship_id"] for p in parts.values())]
    )
    assert "participants" in row["field_keys"]
    for name in ("Demo FDE A", "Education Ontology"):
        assert name not in row["raw"]


async def test_participant_rules_apply(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    r = await s.assign(
        [
            {"role_key": "assignee", "node_id": s.edu["id"]},  # a project is no person
            {"role_key": "project", "node_id": s.edu["id"]},
        ]
    )
    body = _err(r, "endpoint_not_allowed")
    assert body["errors"][0]["loc"] == ["participants", 0, "node_id"]
    counts = await owner_db.fetch(
        "SELECT (SELECT count(*) FROM node WHERE node_type_id = :nt) AS nodes, "
        "(SELECT count(*) FROM relationship) AS rels",
        {"nt": uuid.UUID(s.assignment["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert counts == [{"nodes": 0, "rels": 0}]
    # Unknown role, a foreign or missing participant node, participants on a plain type.
    r = await s.assign([{"role_key": "sponsor", "node_id": s.fde["id"]}], display_name="X")
    body = _err(r, "unknown_participant_role")
    assert body["errors"][0]["loc"] == ["participants", 0, "role_key"]
    r = await s.assign([{"role_key": "assignee", "node_id": str(uuid.uuid4())}], display_name="X")
    assert r.status_code == 404, r.text
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.person["key"],
            "display_name": "Demo FDE B",
            "participants": [{"role_key": "assignee", "node_id": s.fde["id"]}],
        },
        headers=env.editor.headers,
    )
    body = _err(r, "not_an_association")
    assert body["errors"][0]["loc"] == ["participants"]


async def test_participant_cardinality_applies(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build(with_defs=False)
    rt = await env.rel_type(
        "Single Lead",
        forward_label="led by",
        inverse_label="leads",
        source_type_ids=[s.assignment["id"]],
        max_per_source=1,
    )
    r = await _add_def(
        env,
        s.assignment["id"],
        {"role_key": "lead", "label": "Lead", "relationship_type_id": rt["id"]},
    )
    assert r.status_code == 201, r.text
    other = await env.node(s.person["key"], "Demo FDE B")
    r = await s.assign(
        [
            {"role_key": "lead", "node_id": s.fde["id"]},
            {"role_key": "lead", "node_id": other["id"]},
        ],
        display_name="Synthetic Lead Pair",
    )
    body = _err(r, "cardinality_violation")
    assert body["errors"][0]["loc"] == ["participants", 1, "node_id"]
    # The first participant's relationship was inserted before the second failed: all rolled back.
    counts = await owner_db.fetch(
        "SELECT (SELECT count(*) FROM node WHERE node_type_id = :nt) AS nodes, "
        "(SELECT count(*) FROM relationship) AS rels",
        {"nt": uuid.UUID(s.assignment["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert counts == [{"nodes": 0, "rels": 0}]


async def test_display_name_rules(env: Env) -> None:
    s = await Scene(env).build()
    r = await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": s.person["key"]},
        headers=env.editor.headers,
    )
    body = _err(r, "required")
    assert any(e["loc"][-1] == "display_name" for e in body["errors"]), body
    r = await s.assign([{"role_key": "assignee", "node_id": s.fde["id"]}])
    _err(r, "display_name_required")
    r = await s.assign(s.both(), display_name="Synthetic Assignment")
    assert r.status_code == 201, r.text
    assert r.json()["display_name"] == "Synthetic Assignment"


async def test_derived_name_inherits_internal_only(env: Env) -> None:
    s = await Scene(env).build()
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.person["key"],
            "display_name": "Demo FDE C",
            "distribution": "internal_only",
        },
        headers=env.editor.headers,
    )
    assert r.status_code == 201, r.text
    hidden = r.json()
    r = await s.assign(
        [
            {"role_key": "assignee", "node_id": hidden["id"]},
            {"role_key": "project", "node_id": s.edu["id"]},
        ]
    )
    assert r.status_code == 201, r.text
    assert r.json()["distribution"] == "internal_only"
    # An explicit standard request does not launder the derived name either.
    other = await env.node(s.project["key"], "Other Project")
    r = await s.assign(
        [
            {"role_key": "assignee", "node_id": hidden["id"]},
            {"role_key": "project", "node_id": other["id"]},
        ],
        distribution="standard",
    )
    assert r.status_code == 201, r.text
    assert r.json()["distribution"] == "internal_only"
    r = await s.assign(s.both())
    assert r.status_code == 201, r.text
    assert r.json()["distribution"] == "standard"


async def test_missing_participant_is_read_time(env: Env) -> None:
    s = await Scene(env).build()
    r = await s.assign(s.both())
    assert r.status_code == 201, r.text
    node = r.json()
    assignee = next(p for p in node["participants"] if p["role_key"] == "assignee")
    project = next(p for p in node["participants"] if p["role_key"] == "project")
    # Ending the project participant keeps it: ended relationships still count.
    r = await env.client.post(
        f"{env.root}/relationships/{project['relationship_id']}/end",
        json={"valid_to": {"date": "2026-06-30", "precision": "day"}},
        headers={**env.editor.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    r = await env.client.get(f"{env.root}/nodes/{node['id']}", headers=env.viewer.cookies)
    assert r.json()["missing_participants"] == []
    r = await env.client.post(
        f"{env.root}/relationships/{assignee['relationship_id']}/delete",
        json={"confirm": True},
        headers={**env.editor.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    r = await env.client.get(f"{env.root}/nodes/{node['id']}", headers=env.viewer.cookies)
    after = r.json()
    assert after["missing_participants"] == ["assignee"]
    assert after["version"] == node["version"]
    assert [p["role_key"] for p in after["participants"]] == ["project"]


async def test_neighbourhood_collapse_refs(env: Env) -> None:
    s = await Scene(env).build()
    r = await s.assign(s.both())
    node = r.json()
    rel_ids = sorted(p["relationship_id"] for p in node["participants"])
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood",
        params={"focus": s.fde["id"], "depth": 2},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 200, r.text
    nodes = {n["id"]: n for n in r.json()["nodes"]}
    collapse = nodes[node["id"]]["collapse"]
    assert collapse["source_id"] == s.fde["id"] and collapse["target_id"] == s.edu["id"]
    assert sorted(collapse["edge_ids"]) == rel_ids
    assert nodes[s.fde["id"]]["collapse"] is None
    # A second assignee: no single slot-1 participant, so it shows as a node.
    other = await env.node(s.person["key"], "Demo FDE B")
    r = await env.create(s.assigned_person["key"], node["id"], other["id"])
    assert r.status_code == 201, r.text
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood",
        params={"focus": s.fde["id"], "depth": 2},
        headers=env.viewer.cookies,
    )
    nodes = {n["id"]: n for n in r.json()["nodes"]}
    assert nodes[node["id"]]["collapse"] is None


async def test_archived_participant_is_node_archived_at_its_index(
    env: Env, owner_db: OwnerDB
) -> None:
    s = await Scene(env).build()
    r = await env.client.post(
        f"{env.root}/nodes/{s.edu['id']}/archive",
        headers={**env.editor.headers, "If-Match": f'"{s.edu["version"]}"'},
    )
    assert r.status_code == 200, r.text
    r = await s.assign(s.both(), display_name="Synthetic Archived Assignment")
    body = _err(r, "node_archived")
    assert body["errors"][0]["loc"] == ["participants", 1, "node_id"]
    counts = await owner_db.fetch(
        "SELECT (SELECT count(*) FROM node WHERE node_type_id = :nt) AS nodes, "
        "(SELECT count(*) FROM relationship) AS rels",
        {"nt": uuid.UUID(s.assignment["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert counts == [{"nodes": 0, "rels": 0}]


async def test_ended_participant_has_no_collapse(env: Env) -> None:
    s = await Scene(env).build()
    node = (await s.assign(s.both())).json()
    assignee = next(p for p in node["participants"] if p["role_key"] == "assignee")
    r = await env.client.post(
        f"{env.root}/relationships/{assignee['relationship_id']}/end",
        json={"valid_to": {"date": "2026-01-31", "precision": "day"}},
        headers={**env.editor.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    r = await env.client.get(
        f"{env.root}/graph/neighbourhood",
        params={"focus": s.edu["id"], "depth": 1},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 200, r.text
    nodes = {n["id"]: n for n in r.json()["nodes"]}
    assert nodes[node["id"]]["collapse"] is None
    # Ended still counts as a participant for completeness.
    r = await env.client.get(f"{env.root}/nodes/{node['id']}", headers=env.viewer.cookies)
    assert r.json()["missing_participants"] == []


async def test_internal_only_non_slot_participant_keeps_standard(env: Env) -> None:
    s = await Scene(env).build()
    sponsored_by = await env.rel_type(
        "Sponsored By",
        forward_label="sponsored by",
        inverse_label="sponsors",
        source_type_ids=[s.assignment["id"]],
        target_type_ids=[s.person["id"]],
    )
    r = await _add_def(
        env,
        s.assignment["id"],
        {
            "role_key": "sponsor",
            "label": "Sponsor",
            "relationship_type_id": sponsored_by["id"],
            "required": False,
        },
    )
    assert r.status_code == 201, r.text
    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": s.person["key"],
            "display_name": "Demo Sponsor",
            "distribution": "internal_only",
        },
        headers=env.editor.headers,
    )
    hidden = r.json()
    r = await s.assign([*s.both(), {"role_key": "sponsor", "node_id": hidden["id"]}])
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["display_name"] == "Demo FDE A \u2013 Education Ontology"  # en dash
    assert out["distribution"] == "standard"
    assert sorted(p["role_key"] for p in out["participants"]) == ["assignee", "project", "sponsor"]
