"""Actionable import tasks: records created despite a possible duplicate (same_records) and
events or milestones to add with their date (add_dated, resolved with ``add``)."""

from __future__ import annotations

import importlib.util
import json
import uuid
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import text

from octopus.modules.ai.anthropic import AnthropicProvider
from octopus.modules.ai.budget import PilotBudget
from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_bootstrap import _start, _workspace  # pyright: ignore[reportPrivateUsage]
from tests.test_task_resolve import Env, _env, _member  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

MIGRATION = Path(__file__).resolve().parents[1] / "migrations/versions/0044_task_add_dated.py"
DATED_TITLE = "Add the event Security clearance approved with its date (not in who.md)"


async def _event_type(env: Env) -> dict[str, Any]:
    types = (await env.client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
    return next(t for t in types if t["is_event"])


async def _links(env: Env, node_id: str) -> list[dict[str, Any]]:
    r = await env.client.get(f"{env.root}/nodes/{node_id}/relationships", headers=env.admin.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _tasks(env: Env) -> dict[str, dict[str, Any]]:
    tasks = (await env.client.get(f"{env.root}/tasks", headers=env.admin.cookies)).json()
    return {t["title"]: t for t in tasks}


async def test_add_dated_task_adds_the_event_with_its_date_and_links(
    client: httpx.AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    event_type = await _event_type(env)
    hani, jakub = await env.node("Hani B"), await env.node("Jakub N")
    gone = await env.node("Marcin W")
    draft = {
        "name": "Security clearance approved",
        "node_type_id": event_type["id"],
        "links": [
            {"node_id": hani["id"], "relationship_type_key": env.rel_key, "direction": "in"},
            {"node_id": jakub["id"], "relationship_type_key": env.rel_key, "direction": "out"},
            {"node_id": gone["id"], "relationship_type_key": env.rel_key, "direction": "in"},
        ],
    }
    task = await env.task(kind="add_dated", draft=draft, title=DATED_TITLE)
    assert task["kind"] == "add_dated" and task["related_node_id"] is None
    assert task["draft"]["name"] == "Security clearance approved"
    assert task["draft"]["record_kind"] == "event"
    assert [link["display_name"] for link in task["draft"]["links"]] == [
        "Hani B",
        "Jakub N",
        "Marcin W",
    ]
    # An archived record is no longer offered or linked.
    archived = await client.post(
        f"{env.root}/nodes/{gone['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{gone["version"]}"'},
    )
    assert archived.status_code == 200, archived.text
    task = (await _tasks(env))[DATED_TITLE]
    assert [link["display_name"] for link in task["draft"]["links"]] == ["Hani B", "Jakub N"]

    # Refusals: another kind's answer, no date, a viewer, another workspace.
    general = await env.post("/tasks", {"title": "Call back"})
    assert (await env.resolve(general, "add", starts_on="2026-01-15")).json()[
        "code"
    ] == "answer_not_allowed"
    assert (await env.resolve(task, "same")).json()["code"] == "answer_not_allowed"
    assert (await env.resolve(task, "different")).json()["code"] == "answer_not_allowed"
    no_date = await env.resolve(task, "add")
    assert no_date.status_code == 422 and no_date.json()["code"] == "date_required"
    viewer = await _member(env, "viewer")
    assert (await env.resolve(task, "add", viewer, starts_on="2026-01-15")).status_code == 403
    outsider = await create_test_session("dated-outsider@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, outsider)}"
    foreign = await client.post(
        f"{other_root}/tasks/{task['id']}/resolve",
        json={"answer": "add", "starts_on": "2026-01-15"},
        headers={**outsider.headers, "If-Match": f'"{task["version"]}"'},
    )
    assert foreign.status_code == 404

    editor = await _member(env, "editor")
    added = await env.resolve(
        task, "add", editor, starts_on="2026-01-15", title="Security clearance granted"
    )
    assert added.status_code == 200, added.text
    assert added.json()["status"] == "done"
    nodes = (await client.get(f"{env.root}/nodes", headers=env.admin.cookies)).json()["items"]
    event = next(n for n in nodes if n["display_name"] == "Security clearance granted")
    event = await env.get_node(event["id"])
    assert event["type"]["id"] == event_type["id"]
    assert event["starts_on"] == "2026-01-15" and event["event_status"] == "confirmed"
    links = await _links(env, event["id"])
    assert len(links) == 2
    ends = {(link["other"]["id"], link["direction"]) for link in links}
    assert ends == {(hani["id"], "incoming"), (jakub["id"], "outgoing")}
    # A past date needs no confirmation task.
    assert not any(t.startswith("Confirm: ") for t in await _tasks(env))
    assert (await env.resolve(added.json(), "add", starts_on="2026-01-15")).json()[
        "code"
    ] == "task_closed"

    # A future date: planned, with its own Confirm task; the draft name is the default.
    later = await env.task(
        kind="add_dated",
        draft={"name": "Go-live", "node_type_id": event_type["id"]},
        title="Add the event Go-live with its date (not in plan.md)",
    )
    assert (await env.resolve(later, "add", starts_on="2099-03-01")).status_code == 200
    tasks = await _tasks(env)
    assert tasks["Confirm: Go-live"]["kind"] == "confirm_event"

    rows = await owner_db.fetch(
        "SELECT command FROM audit_event WHERE command IN "
        "('graph.resolve_task', 'graph.create_relationship')",
        workspace_id=env.ws,
    )
    commands = [r["command"] for r in rows]
    assert commands.count("graph.resolve_task") == 2
    assert commands.count("graph.create_relationship") == 2


async def test_a_draft_names_only_records_of_its_own_workspace(
    client: httpx.AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    twin = await _env(client)
    event_type = await _event_type(env)
    mine = await env.node("Radoslaw K")
    theirs = await twin.node("Foreign Person")

    # Refused at creation: a record of another workspace doesn't exist here.
    item_id = str(uuid.uuid4())
    body = {
        "title": "Foreign draft",
        "items": [
            {
                "id": item_id,
                "action": "create_task",
                "title": "Add the event Foreign with its date (not in x.md)",
                "kind": "add_dated",
                "draft": {
                    "name": "Foreign",
                    "node_type_id": event_type["id"],
                    "links": [
                        {
                            "node_id": theirs["id"],
                            "relationship_type_key": env.rel_key,
                            "direction": "in",
                        }
                    ],
                },
            }
        ],
    }
    staged = await env.post("/change-sets", body)
    refused = await client.post(
        f"{env.root}/change-sets/{staged['id']}/apply",
        json={"fingerprint": staged["fingerprint"], "approve": [item_id]},
        headers=env.admin.headers,
    )
    assert refused.status_code == 422, refused.text
    # Another kind can't carry a draft, and another workspace's type is refused.
    for extra in (
        {"kind": "general", "draft": {"name": "X", "node_type_id": event_type["id"]}},
        {
            "kind": "add_dated",
            "draft": {"name": "X", "node_type_id": (await _event_type(twin))["id"]},
        },
    ):
        item_id = str(uuid.uuid4())
        staged = await env.post(
            "/change-sets",
            {
                "title": "Bad",
                "items": [{"id": item_id, "action": "create_task", "title": "Bad", **extra}],
            },
        )
        bad = await client.post(
            f"{env.root}/change-sets/{staged['id']}/apply",
            json={"fingerprint": staged["fingerprint"], "approve": [item_id]},
            headers=env.admin.headers,
        )
        assert bad.status_code == 422, bad.text

    # A stored draft naming a foreign record (written below the API) is never exposed or used.
    draft = {
        "name": "Mixed",
        "node_type_id": event_type["id"],
        "links": [
            {"node_id": theirs["id"], "relationship_type_key": env.rel_key, "direction": "in"},
            {"node_id": mine["id"], "relationship_type_key": env.rel_key, "direction": "in"},
        ],
    }
    async with owner_db.connect(env.ws) as conn:
        await conn.execute(text("ALTER TABLE task NO FORCE ROW LEVEL SECURITY"))
        await conn.execute(
            text(
                "INSERT INTO task (workspace_id, title, status, kind, draft) "
                "VALUES (:ws, 'Add the event Mixed with its date (not in x.md)', 'open', "
                "'add_dated', CAST(:draft AS jsonb))"
            ),
            {"ws": env.ws, "draft": json.dumps(draft)},
        )
        await conn.execute(text("ALTER TABLE task FORCE ROW LEVEL SECURITY"))
    task = (await _tasks(env))["Add the event Mixed with its date (not in x.md)"]
    assert [link["node_id"] for link in task["draft"]["links"]] == [mine["id"]]
    assert "Foreign Person" not in json.dumps(task)
    added = await env.resolve(task, "add", starts_on="2026-02-01")
    assert added.status_code == 200, added.text
    assert await _links(twin, theirs["id"]) == []
    assert len(await _links(env, mine["id"])) == 1

    # A stored draft that no longer reads never breaks the task list.
    async with owner_db.connect(env.ws) as conn:
        await conn.execute(text("ALTER TABLE task NO FORCE ROW LEVEL SECURITY"))
        await conn.execute(
            text(
                "INSERT INTO task (workspace_id, title, status, kind, draft) "
                "VALUES (:ws, 'Add the event Broken with its date (not in x.md)', 'open', "
                "'add_dated', CAST(:draft AS jsonb))"
            ),
            {"ws": env.ws, "draft": json.dumps({"name": "   ", "node_type_id": "nope"})},
        )
        await conn.execute(text("ALTER TABLE task FORCE ROW LEVEL SECURITY"))
    broken = (await _tasks(env))["Add the event Broken with its date (not in x.md)"]
    assert broken["draft"] is None


async def test_backfill_turns_undated_event_tasks_into_add_dated(
    client: httpx.AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    event_type = await _event_type(env)
    types = (await client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
    milestone_type = next(t for t in types if t["is_milestone"])
    spec = importlib.util.spec_from_file_location("m0044", MIGRATION)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    titles = {
        "event": DATED_TITLE,
        "milestone": "Add the milestone Phase 1 sign-off with its date (not in plan.pdf)",
        "plain": "Add the event list to the report",
    }
    async with owner_db.connect(env.ws) as conn:
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY"))
        # The constraint added by the migration would refuse a legacy row: dropped meanwhile.
        await conn.execute(text("ALTER TABLE task DROP CONSTRAINT task_draft_kind"))
        for title in titles.values():
            await conn.execute(
                text("INSERT INTO task (workspace_id, title, status) VALUES (:ws, :t, 'open')"),
                {"ws": env.ws, "t": title},
            )
        for statement in migration.BACKFILL_SQL:
            await conn.execute(text(statement))
        await conn.execute(
            text(
                "ALTER TABLE task ADD CONSTRAINT task_draft_kind "
                "CHECK ((kind = 'add_dated') = (draft IS NOT NULL))"
            )
        )
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY"))
    tasks = await _tasks(env)
    event = tasks[titles["event"]]
    assert event["kind"] == "add_dated"
    assert event["draft"] == {
        "name": "Security clearance approved",
        "node_type_id": event_type["id"],
        "record_kind": "event",
        "links": [],
    }
    milestone = tasks[titles["milestone"]]
    assert milestone["draft"]["node_type_id"] == milestone_type["id"]
    assert milestone["draft"]["record_kind"] == "milestone"
    assert tasks[titles["plain"]]["kind"] == "general"
    added = await env.resolve(milestone, "add", starts_on="2027-06-30")
    assert added.status_code == 200, added.text
    nodes = (await client.get(f"{env.root}/nodes", headers=env.admin.cookies)).json()["items"]
    assert "Phase 1 sign-off" in {n["display_name"] for n in nodes}


# --- Through the file import -------------------------------------------------------------


def _respond(scan: dict[str, Any], extract: dict[str, Any]) -> Any:
    def respond(request: httpx.Request) -> httpx.Response:
        system: str = json.loads(request.content)["system"]
        content = json.loads(json.loads(request.content)["messages"][0]["content"])
        if "design the knowledge-graph schema" in system:
            result = scan
        elif "You review schema proposals" in system:
            result = {"merges": []}
        elif "already_found" in content:
            result = {"records": [], "links": [], "client_entries": []}
        else:
            result = extract
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    return respond


async def _import(
    client: httpx.AsyncClient,
    app: FastAPI,
    root: str,
    admin: Any,
    prose: str,
    scan: dict[str, Any],
    extract: dict[str, Any],
) -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(_respond(scan, extract))) as t:
        provider = AnthropicProvider(SecretStr("synthetic-test-key"), "claude-test", client=t)
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (await _start(client, root, admin, prose.encode(), "who.md", use_claude=True)).json()
        while run["phase"] in ("scanning", "extracting"):
            run = (
                await client.post(
                    f"{root}/bootstrap/{run['id']}/advance",
                    headers=admin.headers,
                    json={"version": run["version"]},
                )
            ).json()
    assert run["phase"] == "schema_review", run
    created = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    assert created.status_code == 200, created.text


def _person(name: str, quote: str, aliases: list[str] | None = None) -> dict[str, Any]:
    return {
        "name": name,
        "type": "Person",
        "aliases": aliases or [],
        "description": "",
        "values": [],
        "groups": [],
        "quote": quote,
    }


PERSON_SCAN = {
    "label": "Person",
    "is_person": True,
    "description": "",
    "properties": [],
}


async def test_an_import_record_refused_as_a_possible_duplicate_is_created_with_a_task(
    client: httpx.AsyncClient, app: FastAPI, owner_db: OwnerDB
) -> None:
    root, admin = await _workspace(client)
    person = (
        await client.post(
            f"{root}/node-types",
            headers=admin.headers,
            json={"label": "Person", "has_power_interest": True},
        )
    ).json()
    existing = await client.post(
        f"{root}/nodes",
        headers=admin.headers,
        json={"node_type_key": person["key"], "display_name": "A. Djedid"},
    )
    assert existing.status_code == 201, existing.text
    QUOTE = "Abdallah Djedid (A. Djedid) runs the security office."
    await _import(
        client,
        app,
        root,
        admin,
        QUOTE,
        {"node_types": [{**PERSON_SCAN, "quote": QUOTE}], "relationship_types": [], "groups": []},
        {
            "records": [_person("Abdallah Djedid", QUOTE, ["A. Djedid"])],
            "links": [],
            "client_entries": [],
        },
    )
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    new = next(n for n in nodes if n["display_name"] == "Abdallah Djedid")  # created anyway
    tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    assert not any("by hand" in t["title"] for t in tasks)
    (same,) = [t for t in tasks if t["kind"] == "same_records"]
    assert same["title"] == "Check whether Abdallah Djedid and A. Djedid are the same person"
    assert (same["related_node_id"], same["other_node_id"]) == (new["id"], existing.json()["id"])
    # Created through the reviewer's edit of the staged item, not around the duplicate check.
    edits = await owner_db.fetch(
        "SELECT 1 FROM audit_event WHERE command = 'change_set.edit'",
        workspace_id=uuid.UUID(root.rsplit("/", 1)[1]),
    )
    assert edits


async def test_an_import_record_with_several_possible_duplicates_stays_a_task(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    person = (
        await client.post(
            f"{root}/node-types",
            headers=admin.headers,
            json={"label": "Person", "has_power_interest": True},
        )
    ).json()
    for _ in range(2):
        made = await client.post(
            f"{root}/nodes",
            headers=admin.headers,
            json={
                "node_type_key": person["key"],
                "display_name": "A. Djedid",
                "acknowledge_duplicates": True,
            },
        )
        assert made.status_code == 201, made.text
    QUOTE = "Abdallah Djedid (A. Djedid) runs the security office."
    await _import(
        client,
        app,
        root,
        admin,
        QUOTE,
        {"node_types": [{**PERSON_SCAN, "quote": QUOTE}], "relationship_types": [], "groups": []},
        {
            "records": [_person("Abdallah Djedid", QUOTE, ["A. Djedid"])],
            "links": [],
            "client_entries": [],
        },
    )
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    assert "Abdallah Djedid" not in {n["display_name"] for n in nodes}
    tasks = {
        t["title"]: t for t in (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    }
    by_hand = tasks[
        "Add Abdallah Djedid by hand: Possible duplicate: review the existing entities or "
        "create anyway"
    ]
    assert by_hand["kind"] == "general"


async def test_an_undated_import_event_becomes_an_add_dated_task_with_its_links(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    WHO = "Hani Boudabous and Jakub Nowak lead the security work."
    EVENT = "Security clearance approved for Hani Boudabous and Jakub Nowak."
    prose = "\n".join(["# Who is who", WHO, EVENT])
    scan = {
        "node_types": [
            {**PERSON_SCAN, "quote": WHO},
            {
                "label": "Milestone event",
                "is_person": False,
                "description": "",
                "properties": [],
                "kind": "event",
                "has_notes": False,
                "subtitle_property": None,
                "icon": "calendar",
                "quote": EVENT,
            },
        ],
        "relationship_types": [
            {
                "label": "Concerns",
                "forward_label": "concerns",
                "inverse_label": "concerned by",
                "source_type": "Milestone event",
                "target_type": "Person",
                "symmetric": False,
                "quote": EVENT,
            }
        ],
        "groups": [],
    }
    event = {
        "name": "Security clearance approved",
        "type": "Event",
        "aliases": [],
        "description": "",
        "values": [],
        "groups": [],
        "notes": [],
        "quote": EVENT,
    }
    links = [
        {
            "source": "Security clearance approved",
            "relationship": "concerns",
            "target": name,
            "quote": EVENT,
            "context_quote": None,
        }
        for name in ("Hani Boudabous", "Jakub Nowak")
    ]
    await _import(
        client,
        app,
        root,
        admin,
        prose,
        scan,
        {
            "records": [_person("Hani Boudabous", WHO), _person("Jakub Nowak", WHO), event],
            "links": links,
            "client_entries": [],
        },
    )
    env_tasks = {
        t["title"]: t for t in (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    }
    task = env_tasks[DATED_TITLE]
    assert task["kind"] == "add_dated"
    draft = task["draft"]
    assert draft["name"] == "Security clearance approved" and draft["record_kind"] == "event"
    assert sorted(link["display_name"] for link in draft["links"]) == [
        "Hani Boudabous",
        "Jakub Nowak",
    ]
    assert {link["direction"] for link in draft["links"]} == {"out"}
    added = await client.post(
        f"{root}/tasks/{task['id']}/resolve",
        json={"answer": "add", "starts_on": "2026-11-02"},
        headers={**admin.headers, "If-Match": f'"{task["version"]}"'},
    )
    assert added.status_code == 200, added.text
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    created = next(n for n in nodes if n["display_name"] == "Security clearance approved")
    rels = (
        await client.get(f"{root}/nodes/{created['id']}/relationships", headers=admin.cookies)
    ).json()
    assert len(rels) == 2
