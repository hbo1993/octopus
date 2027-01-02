"""Planned events: dated, hidden-by-default nodes whose confirmation closes an automatic task.

Also covers the node that represents each member (``/me/node``), which the task is assigned to.
"""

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
from tests.test_workspaces import create_ws

VISIT = "Kamil and Abdallah visit DGE"


async def _node_id(client: AsyncClient, root: str, user: SignedInUser, name: str) -> str:
    page = (await client.get(f"{root}/nodes", params={"q": name}, headers=user.cookies)).json()
    (match,) = [n for n in page["items"] if n["display_name"] == name]
    return match["id"]


async def _event(
    client: AsyncClient,
    root: str,
    user: SignedInUser,
    title: str = VISIT,
    starts_on: str | None = "2027-01-04",
    **extra: Any,
) -> Any:
    body: dict[str, Any] = {"node_type_key": "event", "display_name": title, **extra}
    if starts_on is not None:
        body["starts_on"] = starts_on
    return await client.post(f"{root}/nodes", json=body, headers=user.headers)


async def _patch(
    client: AsyncClient, root: str, user: SignedInUser, node: dict[str, Any], body: dict[str, Any]
) -> Any:
    return await client.patch(
        f"{root}/nodes/{node['id']}",
        json=body,
        headers={**user.headers, "If-Match": f'"{node["version"]}"'},
    )


async def _tasks_for(
    client: AsyncClient, root: str, user: SignedInUser, event_id: str
) -> list[dict[str, Any]]:
    tasks = (await client.get(f"{root}/tasks", headers=user.cookies)).json()
    return [t for t in tasks if t["event_id"] == event_id]


async def _involves(
    client: AsyncClient, root: str, user: SignedInUser, event_id: str, other_id: str
) -> None:
    r = await client.post(
        f"{root}/relationships",
        json={"relationship_type_key": "involves", "source_id": event_id, "target_id": other_id},
        headers=user.headers,
    )
    assert r.status_code == 201, r.text


async def test_members_pick_the_node_that_represents_them(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    groups = (await client.get(f"{root}/groups", headers=admin.cookies)).json()
    assert "Unit8" in [g["name"] for g in groups]  # default team group
    workspace = (await client.get(root, headers=admin.cookies)).json()
    assert workspace["self_node"] is None and workspace["team_group"] == "Unit8"

    pm = await _node_id(client, root, admin, "Demo PM")
    linked = await client.put(f"{root}/me/node", json={"node_id": pm}, headers=admin.headers)
    assert linked.status_code == 200, linked.text
    assert linked.json()["self_node"] == {"id": pm, "display_name": "Demo PM"}

    viewer = await _viewer(client, root, admin)
    taken = await client.put(f"{root}/me/node", json={"node_id": pm}, headers=viewer.headers)
    assert taken.status_code == 422 and taken.json()["code"] == "self_node_taken"
    project = await _node_id(client, root, admin, "Education Ontology")
    not_a_person = await client.put(
        f"{root}/me/node", json={"node_id": project}, headers=viewer.headers
    )
    assert not_a_person.status_code == 422 and not_a_person.json()["code"] == "invalid_self_node"
    event = (await _event(client, root, admin)).json()
    an_event = await client.put(
        f"{root}/me/node", json={"node_id": event["id"]}, headers=viewer.headers
    )
    assert an_event.status_code == 422 and an_event.json()["code"] == "invalid_self_node"
    fde = await _node_id(client, root, admin, "Demo FDE A")
    mine = await client.put(f"{root}/me/node", json={"node_id": fde}, headers=viewer.headers)
    assert mine.status_code == 200, mine.text  # viewers can say who they are
    assert (await client.get(root, headers=admin.cookies)).json()["self_node"]["id"] == pm
    # Every member can see who represents whom: the members list carries each member's node.
    members = (await client.get(f"{root}/members", headers=viewer.cookies)).json()
    assert sorted(str(m["node_id"]) for m in members) == sorted([pm, fde])

    stranger = await create_test_session("events-stranger@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    foreign = await client.put(
        f"{other_root}/me/node", json={"node_id": pm}, headers=stranger.headers
    )
    assert foreign.status_code == 404, foreign.text  # a foreign node does not exist here


async def test_planned_event_creates_one_task_that_follows_it(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    pm = await _node_id(client, root, admin, "Demo PM")
    await client.put(f"{root}/me/node", json={"node_id": pm}, headers=admin.headers)

    created = await _event(client, root, admin)
    assert created.status_code == 201, created.text
    event = created.json()
    assert event["event_status"] == "planned" and event["starts_on"] == "2027-01-04"
    (task,) = await _tasks_for(client, root, admin, event["id"])
    assert task["title"] == f"Confirm: {VISIT}"
    assert task["due_on"] == "2027-01-05"  # the day after
    assert task["assignee_id"] == pm  # the creator's own node
    assert task["related_node_id"] == event["id"] and task["status"] == "open"

    moved = await _patch(client, root, admin, event, {"starts_on": "2027-01-10"})
    assert moved.status_code == 200, moved.text
    (task,) = await _tasks_for(client, root, admin, event["id"])
    assert task["due_on"] == "2027-01-11" and task["status"] == "open"

    # Marking the task done does not confirm the event.
    done = await client.patch(
        f"{root}/tasks/{task['id']}",
        json={
            **{k: task[k] for k in ("title", "due_on", "assignee_id", "related_node_id")},
            "status": "done",
            "expected_version": task["version"],
        },
        headers=admin.headers,
    )
    assert done.status_code == 200, done.text
    current = (await client.get(f"{root}/nodes/{event['id']}", headers=admin.cookies)).json()
    assert current["event_status"] == "planned"
    reopened = await client.patch(
        f"{root}/tasks/{task['id']}",
        json={
            **{k: task[k] for k in ("title", "due_on", "assignee_id", "related_node_id")},
            "status": "open",
            "expected_version": done.json()["version"],
        },
        headers=admin.headers,
    )
    assert reopened.status_code == 200, reopened.text

    confirmed = await _patch(client, root, admin, current, {"event_status": "confirmed"})
    assert confirmed.status_code == 200, confirmed.text
    (task,) = await _tasks_for(client, root, admin, event["id"])
    assert task["status"] == "done"
    back = await _patch(client, root, admin, confirmed.json(), {"event_status": "planned"})
    assert back.status_code == 200, back.text
    tasks = await _tasks_for(client, root, admin, event["id"])
    assert len(tasks) == 1 and tasks[0]["status"] == "open"  # still exactly one task

    # A confirmed event recorded after the fact needs no confirmation task.
    past = await _event(client, root, admin, "Kick-off", "2026-11-02", event_status="confirmed")
    assert past.status_code == 201, past.text
    assert await _tasks_for(client, root, admin, past.json()["id"]) == []

    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command IN ('graph.create_node', 'graph.update_node')",
        None,
        uuid.UUID(root.rsplit("/", 1)[-1]),
    )
    keys = {key for row in audit for key in row["field_keys"]}
    assert {"starts_on", "event_status", "confirmation_task"} <= keys
    assert VISIT not in repr(audit) and "2027-01-10" not in repr(audit)  # keys, never values


async def test_deleting_a_planned_event_closes_its_confirmation_task(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    event = (await _event(client, root, admin)).json()
    (task,) = await _tasks_for(client, root, admin, event["id"])
    assert task["status"] == "open"
    impact = (await client.get(f"{root}/nodes/{event['id']}/impact", headers=admin.cookies)).json()
    deleted = await client.post(
        f"{root}/nodes/{event['id']}/delete",
        json={"confirm_fingerprint": impact["fingerprint"]},
        headers={**admin.headers, "If-Match": f'"{impact["version"]}"'},
    )
    assert deleted.status_code in (200, 204), deleted.text
    tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    closed = next(t for t in tasks if t["id"] == task["id"])
    assert closed["status"] == "done"


async def test_event_rules(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    undated = await _event(client, root, admin, starts_on=None)
    assert undated.status_code == 422 and undated.json()["code"] == "event_date_required"
    person = await client.post(
        f"{root}/nodes",
        json={"node_type_key": "person", "display_name": "Ada", "event_status": "planned"},
        headers=admin.headers,
    )
    assert person.status_code == 422 and person.json()["code"] == "event_not_enabled"
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    event_type = next(t for t in types if t["key"] == "event")
    assert event_type["is_event"] is True
    both = await client.patch(
        f"{root}/node-types/{event_type['id']}",
        json={"is_association": True},
        headers={**admin.headers, "If-Match": f'"{event_type["version"]}"'},
    )
    assert both.status_code == 422 and both.json()["code"] == "event_association"


async def test_viewers_read_but_cannot_confirm_and_foreign_events_do_not_exist(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    event = (await _event(client, root, admin)).json()
    viewer = await _viewer(client, root, admin)
    seen = await client.get(f"{root}/nodes/{event['id']}", headers=viewer.cookies)
    assert seen.status_code == 200 and seen.json()["event_status"] == "planned"
    denied = await _patch(client, root, viewer, event, {"event_status": "confirmed"})
    assert denied.status_code == 403, denied.text
    created = await _event(client, root, viewer, "Viewer plan")
    assert created.status_code == 403, created.text

    stranger = await create_test_session("events-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    for path in (f"/nodes/{event['id']}", f"/nodes/{event['id']}/events"):
        assert (await client.get(other_root + path, headers=stranger.cookies)).status_code == 404
        assert (await client.get(root + path, headers=stranger.cookies)).status_code == 404
    write = await client.patch(
        f"{other_root}/nodes/{event['id']}",
        json={"event_status": "confirmed"},
        headers={**stranger.headers, "If-Match": f'"{event["version"]}"'},
    )
    assert write.status_code == 404, write.text
    foreign_tasks = (await client.get(f"{other_root}/tasks", headers=stranger.cookies)).json()
    assert [t for t in foreign_tasks if t["kind"] != "pick_self_node"] == []


async def test_inspector_lists_upcoming_plans_first_then_the_latest(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    pm = await _node_id(client, root, admin, "Demo PM")
    events = [
        ("Old review", "2026-03-01", "confirmed"),
        ("Last workshop", "2026-11-20", "confirmed"),
        ("Missed call", "2026-12-01", "planned"),  # planned but in the past
        ("Steering committee", "2027-03-01", "planned"),
        ("DGE visit", "2027-01-04", "planned"),
        ("Training", "2027-02-01", "planned"),
        ("Unrelated", "2027-01-05", "planned"),
    ]
    for title, day, status in events:
        created = await _event(client, root, admin, title, day, event_status=status)
        assert created.status_code == 201, created.text
        if title != "Unrelated":
            await _involves(client, root, admin, created.json()["id"], pm)

    viewer = await _viewer(client, root, admin)
    listed = (await client.get(f"{root}/nodes/{pm}/events", headers=viewer.cookies)).json()
    assert listed["total"] == 6
    assert [(e["display_name"], e["event_status"], e["upcoming"]) for e in listed["items"]] == [
        ("DGE visit", "planned", True),
        ("Training", "planned", True),
        ("Steering committee", "planned", True),
        ("Missed call", "planned", False),
        ("Last workshop", "confirmed", False),
    ]
    everything = (
        await client.get(
            f"{root}/nodes/{pm}/events", params={"all": "true"}, headers=viewer.cookies
        )
    ).json()
    assert everything["total"] == 6 and len(everything["items"]) == 6
    assert everything["items"][-1]["display_name"] == "Old review"


async def test_event_list_carries_description_and_the_others_involved(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    pm = await _node_id(client, root, admin, "Demo PM")
    other = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    colleague = next(n for n in other if n["id"] != pm and n["type"]["key"] != "event")
    created = await _event(
        client,
        root,
        admin,
        "Kick-off",
        "2026-11-02",
        event_status="confirmed",
        properties={"description": {"state": "value", "value": "Scope agreed."}},
    )
    assert created.status_code == 201, created.text
    event_id = created.json()["id"]
    await _involves(client, root, admin, event_id, pm)
    await _involves(client, root, admin, event_id, colleague["id"])

    listed = (await client.get(f"{root}/nodes/{pm}/events", headers=admin.cookies)).json()
    (item,) = [e for e in listed["items"] if e["id"] == event_id]
    assert item["description"] == "Scope agreed."
    assert [p["id"] for p in item["participants"]] == [colleague["id"]]
    # From the colleague's side, Demo PM is the other one involved.
    theirs = (
        await client.get(f"{root}/nodes/{colleague['id']}/events", headers=admin.cookies)
    ).json()
    (mirror,) = [e for e in theirs["items"] if e["id"] == event_id]
    assert [p["id"] for p in mirror["participants"]] == [pm]


async def test_ai_proposes_events_and_describes_plans_as_plans(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Plan the DGE visit",
        [
            {
                "kind": "create_event",
                "title": VISIT,
                "date": "2027-01-04",
                "involves": ["Demo PM", "Education Ontology"],
            }
        ],
    )
    assert [item["action"] for item in draft["items"]] == [
        "create_node",
        "create_relationship",
        "create_relationship",
    ]
    assert draft["items"][0]["node"]["event_status"] == "planned"
    pm = await _node_id(client, root, admin, "Demo PM")
    assert (await client.get(f"{root}/nodes/{pm}/events", headers=admin.cookies)).json()[
        "total"
    ] == 0  # staged, not applied
    await _apply(client, root, admin, draft)
    event_id = await _node_id(client, root, admin, VISIT)
    (task,) = await _tasks_for(client, root, admin, event_id)
    assert task["title"] == f"Confirm: {VISIT}" and task["status"] == "open"

    agent.script(
        use(("inspect_node", {"name": "Demo PM", "view": "overview"})),
        say("Demo PM is planned to visit DGE on 2027-01-04."),
    )
    answered = await chat(client, root, admin, "What is coming up for Demo PM?")
    assert answered.status_code == 200, answered.text
    facts = json.loads(agent.tool_results(len(agent.calls) - 1)[0]["content"])["facts"]
    visit = [f for f in facts if VISIT in f["statement"]]
    assert (
        visit and "planned event on 2027-01-04 (it has not happened yet)" in visit[0]["statement"]
    )
    assert "Describe a planned event as a plan" in agent.calls[-1]["system"]

    confirm = await _stage(
        client,
        agent,
        root,
        admin,
        "The visit happened",
        [{"kind": "update_event", "name": VISIT, "status": "confirmed"}],
    )
    (item,) = confirm["items"]
    assert item["action"] == "edit_node_fields" and item["event_status"] == "confirmed"
    await _apply(client, root, admin, confirm)
    (task,) = await _tasks_for(client, root, admin, event_id)
    assert task["status"] == "done"


async def test_a_new_link_to_or_from_an_event_starts_on_its_date(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    event = (await _event(client, root, admin, starts_on="2026-01-04")).json()
    other = (await _event(client, root, admin, title="Second event", starts_on="2026-02-01")).json()
    future = (await _event(client, root, admin, title="Later event", starts_on="2999-01-01")).json()
    pm = await _node_id(client, root, admin, "Demo PM")

    async def link(source: str, target: str, **extra: Any) -> dict[str, Any]:
        r = await client.post(
            f"{root}/relationships",
            json={"relationship_type_key": "involves", "source_id": source, "target_id": target}
            | extra,
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
        return r.json()

    # No validity given: the start is the event's date, the end stays open.
    created = await link(event["id"], pm)
    assert created["validity"] == {
        "from": {"date": "2026-01-04", "precision": "day"},
        "to": {"status": "open"},
    }
    # A future event keeps the start unknown, so the link stays in today's view.
    assert (await link(future["id"], pm))["validity"]["from"] == {"status": "unknown"}
    # Both endpoints are events: the source's date wins.
    both = await link(other["id"], event["id"])
    assert both["validity"]["from"] == {"date": "2026-02-01", "precision": "day"}
    # An explicit validity is never overridden.
    explicit = await link(
        event["id"],
        await _node_id(client, root, admin, "Demo FDE A"),
        validity={"from": {"status": "unknown"}, "to": {"status": "open"}},
    )
    assert explicit["validity"]["from"] == {"status": "unknown"}


async def test_workspace_events_list_every_event_with_everyone_involved(
    client: AsyncClient,
) -> None:
    """The side panel on the Graph and Client tabs lists every event of the workspace
    (product owner, 2027-01-02). Viewers read it; other workspaces see none of it."""
    root, admin = await _seed(client)
    pm = await _node_id(client, root, admin, "Demo PM")
    linked = (await _event(client, root, admin, "Kick-off", "2026-11-02")).json()
    await _involves(client, root, admin, linked["id"], pm)
    alone = (await _event(client, root, admin, "Steering committee", "2027-03-01")).json()
    viewer = await _viewer(client, root, admin)
    listed = (await client.get(f"{root}/events", headers=viewer.cookies)).json()
    by_id = {e["id"]: e for e in listed["items"]}
    assert {linked["id"], alone["id"]} <= set(by_id)
    assert listed["total"] == len(listed["items"])
    assert [p["id"] for p in by_id[linked["id"]]["participants"]] == [pm]
    assert by_id[alone["id"]]["participants"] == []

    stranger = await create_test_session("events-list-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    theirs = (await client.get(f"{other_root}/events", headers=stranger.cookies)).json()
    assert not {linked["id"], alone["id"]} & {e["id"] for e in theirs["items"]}
    assert (await client.get(f"{root}/events", headers=stranger.cookies)).status_code == 404
