"""M1.4 Appendix A time scenarios on the synthetic DGE ontology.

Loads `fixtures/synthetic/dge/ontology.json` through the normal ontology commands (context-capable
Project, the Assignment association with its two participant roles, REPORTS_TO with one manager
per source per project, LEADS with validity, symmetric COLLABORATES_WITH) and proves scenario
checks 1 and 2 plus the per-project cardinality and symmetric single storage. These tests exercise
Tasks 1-4 only; no product code is specific to them. Synthetic names only.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.dge import load_dge_ontology
from tests.helpers import Env, OwnerDB
from tests.test_workspaces import create_ws

MAR_JUN_2026 = {
    "from": {"date": "2026-03-01", "precision": "month"},
    "to": {"date": "2026-06-01", "precision": "month"},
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


async def _relate(
    env: Env,
    type_key: str,
    src: dict[str, Any],
    tgt: dict[str, Any],
    *,
    validity: dict[str, Any] | None = None,
    context: dict[str, Any] | None = None,
) -> Any:
    body: dict[str, Any] = {
        "relationship_type_key": type_key,
        "source_id": src["id"],
        "target_id": tgt["id"],
    }
    if validity is not None:
        body["validity"] = validity
    if context is not None:
        body["context_node_id"] = context["id"]
    return await env.client.post(f"{env.root}/relationships", json=body, headers=env.editor.headers)


async def _created(r: Any) -> dict[str, Any]:
    assert r.status_code == 201, r.text
    out: dict[str, Any] = r.json()
    return out


async def test_scenario_fde_assignment_reporting_employment(env: Env) -> None:
    """Appendix A check 1: one Person node, no duplication."""
    await load_dge_ontology(env.client, env.ws, env.admin)
    fde = await env.node("person", "Demo FDE A")
    pm = await env.node("person", "Demo PM")
    edu = await env.node("project", "Education Ontology")
    company = await env.node("organization", "Demo Consulting Company")

    r = await env.client.post(
        f"{env.root}/nodes",
        json={
            "node_type_key": "assignment",
            "participants": [
                {"role_key": "assignee", "node_id": fde["id"]},
                {"role_key": "project", "node_id": edu["id"]},
            ],
            "properties": {
                "role": {"state": "value", "value": "fde"},
                "allocation": {"state": "value", "value": "50"},
                "period": {"state": "value", "value": MAR_JUN_2026},
            },
        },
        headers=env.editor.headers,
    )
    assignment = await _created(r)
    assert assignment["display_name"] == "Demo FDE A \u2013 Education Ontology"
    assert assignment["missing_participants"] == []
    assert assignment["properties"]["role"]["value"] == "fde"
    assert assignment["properties"]["allocation"]["value"] == "50"

    reports = await _created(
        await _relate(env, "reports_to", fde, pm, validity=MAR_JUN_2026, context=edu)
    )
    employed = await _created(await _relate(env, "employed_by", fde, company))

    r = await env.client.get(
        f"{env.root}/nodes",
        params={"type": "person", "q": "Demo FDE A"},
        headers=env.viewer.headers,
    )
    assert r.status_code == 200, r.text
    assert [n["id"] for n in r.json()["items"]] == [fde["id"]]

    rows = {x["relationship_type"]["key"]: x for x in await env.node_rels(fde["id"])}
    assert set(rows) == {"assigned_person", "reports_to", "employed_by"}
    assigned = rows["assigned_person"]
    assert assigned["label"] == "has assignment"  # inverse label from the person's side
    assert assigned["direction"] == "incoming"
    assert assigned["other"]["id"] == assignment["id"]
    reporting = rows["reports_to"]
    assert reporting["id"] == reports["id"]
    assert reporting["label"] == "reports to" and reporting["direction"] == "outgoing"
    assert reporting["other"]["display_name"] == "Demo PM"
    assert reporting["context"]["display_name"] == "Education Ontology"
    assert reporting["validity"] == MAR_JUN_2026
    assert rows["employed_by"]["id"] == employed["id"]
    assert rows["employed_by"]["label"] == "employed by"
    assert rows["employed_by"]["other"]["display_name"] == "Demo Consulting Company"


async def test_scenario_who_led_in_march(env: Env) -> None:
    """Appendix A check 2: LEADS with validity dates plus the as-of filter."""
    await load_dge_ontology(env.client, env.ws, env.admin)
    case = await env.node("ai_use_case", "Education AI Use Case")
    earlier = await env.node("person", "Demo Lead B")
    march = await env.node("person", "Demo Lead C")
    await _created(
        await _relate(
            env,
            "leads",
            earlier,
            case,
            validity={
                "from": {"date": "2026-01-01", "precision": "day"},
                "to": {"date": "2026-02-28", "precision": "day"},
            },
        )
    )
    led = await _created(
        await _relate(
            env,
            "leads",
            march,
            case,
            validity={
                "from": {"date": "2026-03-01", "precision": "day"},
                "to": {"date": "2026-06-30", "precision": "day"},
            },
        )
    )

    rows = await env.node_rels(case["id"], as_of="2026-03-15")
    assert [(x["id"], x["other"]["display_name"]) for x in rows] == [(led["id"], "Demo Lead C")]
    assert rows[0]["label"] == "led by" and rows[0]["as_of_certainty"] == "definite"
    # Without as-of both leaders are listed; February answers the other one.
    assert len(await env.node_rels(case["id"])) == 2
    feb = await env.node_rels(case["id"], as_of="2026-02-15")
    assert [x["other"]["display_name"] for x in feb] == ["Demo Lead B"]


async def test_reports_to_per_project_cardinality(env: Env) -> None:
    await load_dge_ontology(env.client, env.ws, env.admin)
    fde = await env.node("person", "Demo FDE A")
    pm = await env.node("person", "Demo PM")
    other_pm = await env.node("person", "Demo PM B")
    edu = await env.node("project", "Education Ontology")
    health = await env.node("project", "Health Ontology")

    first = await _created(
        await _relate(env, "reports_to", fde, pm, validity=MAR_JUN_2026, context=edu)
    )
    r = await _relate(env, "reports_to", fde, other_pm, validity=MAR_JUN_2026, context=edu)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["type"] == "validation_failed" and body["code"] == "cardinality_violation"
    assert body["conflicting_ids"] == [first["id"]]
    assert body["scope"] == "per_context_node" and body["side"] == "source" and body["max"] == 1

    await _created(
        await _relate(env, "reports_to", fde, other_pm, validity=MAR_JUN_2026, context=health)
    )


async def test_collaborates_with_stored_once_shown_from_both_ends(
    env: Env, owner_db: OwnerDB
) -> None:
    """S03: a symmetric type is stored once and shown from both ends."""
    await load_dge_ontology(env.client, env.ws, env.admin)
    a = await env.node("person", "Demo FDE A")
    b = await env.node("person", "Demo PM")
    rel = await _created(await _relate(env, "collaborates_with", b, a))

    rows = await owner_db.fetch(
        "SELECT r.id FROM relationship r JOIN relationship_type t "
        "ON t.workspace_id = r.workspace_id AND t.id = r.relationship_type_id "
        "WHERE t.key = 'collaborates_with'",
        workspace_id=uuid.UUID(env.ws),
    )
    assert [str(x["id"]) for x in rows] == [rel["id"]]

    for me, other in ((a, b), (b, a)):
        listed = await env.node_rels(me["id"])
        assert [(x["id"], x["label"], x["direction"], x["other"]["id"]) for x in listed] == [
            (rel["id"], "collaborates with", "symmetric", other["id"])
        ]
