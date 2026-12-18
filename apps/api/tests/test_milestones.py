"""Milestones: goals with a target date, an owner, progress from linked events and acyclic
dependencies. The status is set by people only; linked events never change it."""

import json
import uuid
from typing import Any

from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_ai_conversations import (  # pyright: ignore[reportPrivateUsage]
    Scripted,
    _apply,
    _seed,
    _stage,
    _viewer,
    chat,
    say,
    use,
)
from tests.test_ai_conversations import agent as agent
from tests.test_events import (
    _event,  # pyright: ignore[reportPrivateUsage]
    _node_id,  # pyright: ignore[reportPrivateUsage]
    _patch,  # pyright: ignore[reportPrivateUsage]
)
from tests.test_workspaces import create_ws

PILOT = "Pilot live at DGE"


async def _milestone(
    client: AsyncClient,
    root: str,
    user: SignedInUser,
    title: str = PILOT,
    target: str | None = "2027-03-31",
    **extra: Any,
) -> Any:
    body: dict[str, Any] = {"node_type_key": "milestone", "display_name": title, **extra}
    if target is not None:
        body["starts_on"] = target
    return await client.post(f"{root}/nodes", json=body, headers=user.headers)


async def _link(
    client: AsyncClient, root: str, user: SignedInUser, kind: str, source: str, target: str
) -> Any:
    return await client.post(
        f"{root}/relationships",
        json={"relationship_type_key": kind, "source_id": source, "target_id": target},
        headers=user.headers,
    )


async def _rows(client: AsyncClient, root: str, user: SignedInUser) -> list[dict[str, Any]]:
    response = await client.get(f"{root}/milestones", headers=user.cookies)
    assert response.status_code == 200, response.text
    return response.json()["items"]


async def _get(client: AsyncClient, root: str, user: SignedInUser, node_id: str) -> Any:
    return (await client.get(f"{root}/nodes/{node_id}", headers=user.cookies)).json()


async def test_status_changes_only_by_a_person_and_progress_follows_events(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    created = await _milestone(client, root, admin)
    assert created.status_code == 201, created.text
    milestone = created.json()
    assert milestone["milestone_status"] == "not_started"
    assert milestone["milestone_status_changed_by"]["display_name"]
    pm = await _node_id(client, root, admin, "Demo PM")
    assert (await _link(client, root, admin, "has_owner", milestone["id"], pm)).status_code == 201

    visit = (await _event(client, root, admin, "Discovery visit", "2099-01-04")).json()
    kickoff = (
        await _event(client, root, admin, "Kick-off", "2026-11-02", event_status="confirmed")
    ).json()
    for event in (visit, kickoff):
        linked = await _link(
            client, root, admin, "contributes_to_milestone", event["id"], milestone["id"]
        )
        assert linked.status_code == 201, linked.text

    (row,) = await _rows(client, root, admin)
    assert row["owner"] == {"id": pm, "display_name": "Demo PM"}
    assert (row["confirmed_events"], row["planned_events"]) == (1, 1)
    assert row["next_date"] == "2099-01-04"
    assert row["milestone_status"] == "not_started"

    # Confirming a linked event moves progress, never the status.
    confirmed = await _patch(client, root, admin, visit, {"event_status": "confirmed"})
    assert confirmed.status_code == 200, confirmed.text
    (row,) = await _rows(client, root, admin)
    assert (row["confirmed_events"], row["planned_events"]) == (2, 0)
    assert row["next_date"] is None
    current = await _get(client, root, admin, milestone["id"])
    assert current["milestone_status"] == "not_started"
    assert current["version"] == milestone["version"]  # links never write to the milestone

    # A person sets it; the change records when and who.
    at_risk = await _patch(client, root, admin, current, {"milestone_status": "at_risk"})
    assert at_risk.status_code == 200, at_risk.text
    assert at_risk.json()["milestone_status"] == "at_risk"
    (row,) = await _rows(client, root, admin)
    assert row["milestone_status"] == "at_risk" and row["status_changed_at"]
    assert row["status_changed_by"]["id"] == str(admin.user_id)

    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command = 'graph.update_node'",
        None,
        uuid.UUID(root.rsplit("/", 1)[-1]),
    )
    keys = {key for row in audit for key in row["field_keys"]}
    assert "milestone_status" in keys
    assert not any("at_risk" in json.dumps(dict(row), default=str) for row in audit)


async def test_milestone_rules(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    undated = await _milestone(client, root, admin, target=None)
    assert undated.status_code == 422 and undated.json()["code"] == "milestone_date_required"
    pm = await _node_id(client, root, admin, "Demo PM")
    person = await _get(client, root, admin, pm)
    not_one = await _patch(client, root, admin, person, {"milestone_status": "achieved"})
    assert not_one.status_code == 422 and not_one.json()["code"] == "milestone_not_enabled"
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    event_type = next(t for t in types if t["key"] == "event")
    both = await client.patch(
        f"{root}/node-types/{event_type['id']}",
        json={"is_milestone": True},
        headers={**admin.headers, "If-Match": f'"{event_type["version"]}"'},
    )
    assert both.status_code == 422 and both.json()["code"] == "milestone_kind"


async def test_dependency_cycles_are_rejected_and_achieving_warns(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    a = (await _milestone(client, root, admin, "A: data access", "2027-01-31")).json()
    b = (await _milestone(client, root, admin, "B: model live", "2027-02-28")).json()
    c = (await _milestone(client, root, admin, "C: rollout", "2027-03-31")).json()
    assert (await _link(client, root, admin, "depends_on", c["id"], b["id"])).status_code == 201
    assert (await _link(client, root, admin, "depends_on", b["id"], a["id"])).status_code == 201
    for source, target in ((a, c), (a, b), (b, c), (a, a)):
        cycle = await _link(client, root, admin, "depends_on", source["id"], target["id"])
        assert cycle.status_code == 422, cycle.text
        assert cycle.json()["code"] in ("cycle_not_allowed", "self_loop_not_allowed")

    rows = {r["display_name"]: r for r in await _rows(client, root, admin)}
    assert [d["display_name"] for d in rows["C: rollout"]["open_dependencies"]] == ["B: model live"]

    # Achieving C while B is open succeeds and returns the open dependency as the warning.
    achieved = await _patch(client, root, admin, c, {"milestone_status": "achieved"})
    assert achieved.status_code == 200, achieved.text
    assert achieved.json()["milestone_status"] == "achieved"
    assert [d["display_name"] for d in achieved.json()["open_dependencies"]] == ["B: model live"]

    done_a = await _patch(client, root, admin, a, {"milestone_status": "achieved"})
    assert done_a.json()["open_dependencies"] == []
    done_b = await _patch(client, root, admin, b, {"milestone_status": "achieved"})
    assert done_b.json()["open_dependencies"] == []  # A is achieved: nothing open


async def test_viewers_read_milestones_and_foreign_ones_do_not_exist(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    milestone = (await _milestone(client, root, admin)).json()
    viewer = await _viewer(client, root, admin)
    assert [r["id"] for r in await _rows(client, root, viewer)] == [milestone["id"]]
    denied = await _patch(client, root, viewer, milestone, {"milestone_status": "achieved"})
    assert denied.status_code == 403, denied.text
    assert (await _milestone(client, root, viewer, "Viewer goal")).status_code == 403

    stranger = await create_test_session("milestones-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    assert (await client.get(f"{other_root}/milestones", headers=stranger.cookies)).json() == {
        "items": []
    }
    assert (await client.get(f"{root}/milestones", headers=stranger.cookies)).status_code == 404
    foreign = await client.get(f"{other_root}/nodes/{milestone['id']}", headers=stranger.cookies)
    assert foreign.status_code == 404


async def test_milestones_tab_sorts_by_target_date(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    for title, target in (("Late", "2027-09-30"), ("Early", "2027-01-31"), ("Mid", "2027-05-31")):
        assert (await _milestone(client, root, admin, title, target)).status_code == 201
    assert [r["display_name"] for r in await _rows(client, root, admin)] == ["Early", "Mid", "Late"]


async def test_ai_proposes_milestones_and_cites_progress(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    base = (await _milestone(client, root, admin, "Data access", "2027-01-31")).json()
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Add the pilot milestone",
        [
            {
                "kind": "create_milestone",
                "title": PILOT,
                "target_date": "2027-03-31",
                "owner": "Demo PM",
                "depends_on": ["Data access"],
            }
        ],
    )
    assert [item["action"] for item in draft["items"]] == [
        "create_node",
        "create_relationship",
        "create_relationship",
    ]
    assert [item["relationship_type_key"] for item in draft["items"][1:]] == [
        "has_owner",
        "depends_on",
    ]
    assert await _rows(client, root, admin) == [
        r for r in await _rows(client, root, admin) if r["id"] == base["id"]
    ]  # staged, not applied
    await _apply(client, root, admin, draft)
    pilot = await _node_id(client, root, admin, PILOT)
    for title, day, status in (
        ("Kick-off", "2026-11-02", "confirmed"),
        ("Go-live", "2099-03-30", "planned"),
    ):
        event = (await _event(client, root, admin, title, day, event_status=status)).json()
        assert (
            await _link(client, root, admin, "contributes_to_milestone", event["id"], pilot)
        ).status_code == 201

    agent.script(
        use(("inspect_node", {"name": PILOT, "view": "overview"})),
        say("One event is confirmed and one is planned."),
    )
    answered = await chat(client, root, admin, "How is the pilot milestone going?")
    assert answered.status_code == 200, answered.text
    facts = json.loads(agent.tool_results(len(agent.calls) - 1)[0]["content"])["facts"]
    statements = [f["statement"] for f in facts]
    assert any("1 confirmed and 1 planned" in s and "not started" in s for s in statements)
    assert any("Kick-off" in s and "confirmed event on 2026-11-02" in s for s in statements)
    assert any("Go-live" in s and "planned event on 2099-03-30" in s for s in statements)
    assert "never implies the status" in agent.calls[-1]["system"]

    status = await _stage(
        client,
        agent,
        root,
        admin,
        "Mark it in progress",
        [{"kind": "update_milestone", "name": PILOT, "status": "in_progress"}],
    )
    (item,) = status["items"]
    assert item["action"] == "edit_node_fields" and item["milestone_status"] == "in_progress"
    assert (await _get(client, root, admin, pilot))["milestone_status"] == "not_started"
    await _apply(client, root, admin, status)
    assert (await _get(client, root, admin, pilot))["milestone_status"] == "in_progress"


async def test_the_entity_list_can_leave_out_events_and_milestones(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    assert (await _milestone(client, root, admin)).status_code == 201
    assert (await _event(client, root, admin, "Kickoff")).status_code == 201

    async def names(**params: Any) -> set[str]:
        page = await client.get(f"{root}/nodes", params=params, headers=admin.cookies)
        assert page.status_code == 200, page.text
        return {n["display_name"] for n in page.json()["items"]}

    everything = await names(limit=200)
    assert {PILOT, "Kickoff"} <= everything
    records = await names(limit=200, exclude_built_in=True)
    assert PILOT not in records and "Kickoff" not in records
    assert records == everything - {PILOT, "Kickoff"} and records  # other records stay
