"""Event channels (ADR-0026): an administrator-managed list per workspace; events carry one.

Covers the channel commands (admin only, workspace-scoped), the channel on events (event types
only, audit keys only, archived channels kept but not newly assigned, foreign IDs refused),
Octopilot proposals (staged, never written) and the migration that turns a custom "Interaction"
type into events without losing data.
"""

import importlib.util
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType
from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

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
from tests.test_events import _event, _node_id, _patch  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

MIGRATION = Path(__file__).resolve().parents[1] / "migrations/versions/0048_event_channels.py"


async def _channels(client: AsyncClient, root: str, user: SignedInUser) -> list[dict[str, Any]]:
    r = await client.get(f"{root}/event-channels", headers=user.cookies)
    assert r.status_code == 200, r.text
    return r.json()


async def _channel(client: AsyncClient, root: str, user: SignedInUser, name: str) -> dict[str, Any]:
    (found,) = [c for c in await _channels(client, root, user) if c["name"] == name]
    return found


async def _editor(client: AsyncClient, root: str, admin: SignedInUser) -> SignedInUser:
    editor = await create_test_session("channel-editor@synthetic.test")
    joined = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": editor.email, "role": "editor", "reason": "Channel test"},
    )
    assert joined.status_code == 201, joined.text
    return editor


async def test_new_workspaces_get_the_default_channels_and_event_notes(
    client: AsyncClient,
) -> None:
    admin = await create_test_session("channels-new@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    channels = await _channels(client, root, admin)
    assert [(c["name"], c["icon_key"], c["archived"]) for c in channels] == [
        ("Meeting", "users", False),
        ("Call", "phone", False),
        ("Email", "mail", False),
        ("Chat", "message-square", False),
        ("Workshop", "lightbulb", False),
        ("Work", "wrench", False),
    ]
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    (event_type,) = [t for t in types if t["is_event"]]
    assert event_type["has_notes"] is True


async def test_only_admins_manage_channels_and_everyone_reads_them(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    viewer = await _viewer(client, root, admin)
    editor = await _editor(client, root, admin)
    assert len(await _channels(client, root, viewer)) == 6  # viewers read the list

    body = {"name": "Site visit", "icon_key": "map-pin"}
    for user in (viewer, editor):
        denied = await client.post(f"{root}/event-channels", json=body, headers=user.headers)
        assert denied.status_code == 403, denied.text
    created = await client.post(f"{root}/event-channels", json=body, headers=admin.headers)
    assert created.status_code == 201, created.text
    visit = created.json()
    assert visit["position"] == 6 and visit["archived"] is False
    duplicate = await client.post(
        f"{root}/event-channels",
        json={"name": "site VISIT", "icon_key": "phone"},
        headers=admin.headers,
    )
    assert duplicate.status_code == 422 and duplicate.json()["code"] == "duplicate_channel"
    unknown_icon = await client.post(
        f"{root}/event-channels",
        json={"name": "Fax", "icon_key": "not-an-icon"},
        headers=admin.headers,
    )
    assert unknown_icon.status_code == 422

    if_match = {"If-Match": f'"{visit["version"]}"'}
    for user in (viewer, editor):
        denied = await client.patch(
            f"{root}/event-channels/{visit['id']}",
            json={"name": "Visit"},
            headers={**user.headers, **if_match},
        )
        assert denied.status_code == 403, denied.text
    renamed = await client.patch(
        f"{root}/event-channels/{visit['id']}",
        json={"name": "Visit", "icon_key": "flag"},
        headers={**admin.headers, **if_match},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Visit" and renamed.json()["icon_key"] == "flag"
    stale = await client.patch(
        f"{root}/event-channels/{visit['id']}",
        json={"name": "Again"},
        headers={**admin.headers, **if_match},
    )
    assert stale.status_code == 409

    ids = [c["id"] for c in await _channels(client, root, admin)]
    reordered_ids = list(reversed(ids))
    denied = await client.put(
        f"{root}/event-channel-order", json={"channel_ids": reordered_ids}, headers=editor.headers
    )
    assert denied.status_code == 403
    partial = await client.put(
        f"{root}/event-channel-order", json={"channel_ids": ids[:2]}, headers=admin.headers
    )
    assert partial.status_code == 422 and partial.json()["code"] == "invalid_channel_order"
    reordered = await client.put(
        f"{root}/event-channel-order", json={"channel_ids": reordered_ids}, headers=admin.headers
    )
    assert reordered.status_code == 200, reordered.text
    assert [c["id"] for c in await _channels(client, root, viewer)] == reordered_ids

    # Another workspace's channel does not exist here.
    stranger = await create_test_session("channels-stranger@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    foreign = await client.patch(
        f"{other_root}/event-channels/{visit['id']}",
        json={"name": "Mine"},
        headers={**stranger.headers, "If-Match": '"2"'},
    )
    assert foreign.status_code == 404, foreign.text
    assert (await client.get(f"{root}/event-channels", headers=stranger.cookies)).status_code == 404

    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    audit = await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event WHERE command LIKE '%event_channel%'",
        None,
        ws,
    )
    commands = {row["command"] for row in audit}
    assert commands == {
        "graph.create_event_channel",
        "graph.update_event_channel",
        "graph.reorder_event_channels",
    }
    assert "Site visit" not in json.dumps([dict(r) for r in audit], default=str)


async def test_channel_on_events_set_cleared_and_kept_when_archived(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    call = await _channel(client, root, admin, "Call")
    email = await _channel(client, root, admin, "Email")

    event = await _event(client, root, admin, title="Call with DGE", event_channel_id=call["id"])
    assert event.status_code == 201, event.text
    event = event.json()
    assert event["event_channel_id"] == call["id"]
    pm = await _node_id(client, root, admin, "Demo PM")
    linked = await client.post(
        f"{root}/relationships",
        json={"relationship_type_key": "involves", "source_id": event["id"], "target_id": pm},
        headers=admin.headers,
    )
    assert linked.status_code == 201, linked.text
    rows = (await client.get(f"{root}/nodes/{pm}/events", headers=admin.cookies)).json()["items"]
    assert rows[0]["event_channel_id"] == call["id"]
    neighbourhood = (
        await client.get(
            f"{root}/graph/neighbourhood",
            params={"focus": pm, "types": "involves"},
            headers=admin.cookies,
        )
    ).json()
    shown = [n for n in neighbourhood["nodes"] if n["id"] == event["id"]]
    assert shown and shown[0]["event_channel_id"] == call["id"]

    changed = await _patch(client, root, admin, event, {"event_channel_id": email["id"]})
    assert changed.status_code == 200 and changed.json()["event_channel_id"] == email["id"]
    cleared = await _patch(client, root, admin, changed.json(), {"event_channel_id": "clear"})
    assert cleared.status_code == 200 and cleared.json()["event_channel_id"] is None
    kept = await _patch(client, root, admin, cleared.json(), {"display_name": "Call with DGE team"})
    assert kept.json()["event_channel_id"] is None  # omitted keeps it

    # Event types only.
    person = (await client.get(f"{root}/nodes/{pm}", headers=admin.cookies)).json()
    refused = await _patch(client, root, admin, person, {"event_channel_id": call["id"]})
    assert refused.status_code == 422 and refused.json()["code"] == "event_not_enabled"
    refused = await client.post(
        f"{root}/nodes",
        json={"node_type_key": "person", "display_name": "Someone", "event_channel_id": call["id"]},
        headers=admin.headers,
    )
    assert refused.status_code == 422 and refused.json()["code"] == "event_not_enabled"
    assert person["event_channel_id"] is None

    # Viewers can't set it.
    viewer = await _viewer(client, root, admin)
    denied = await _patch(client, root, viewer, kept.json(), {"event_channel_id": call["id"]})
    assert denied.status_code == 403

    # Archiving keeps the stored value; the archived channel can't be newly chosen.
    on_call = await _patch(client, root, admin, kept.json(), {"event_channel_id": call["id"]})
    on_call = on_call.json()
    archived = await client.patch(
        f"{root}/event-channels/{call['id']}",
        json={"archived": True},
        headers={**admin.headers, "If-Match": f'"{call["version"]}"'},
    )
    assert archived.status_code == 200 and archived.json()["archived"] is True
    still = (await client.get(f"{root}/nodes/{event['id']}", headers=admin.cookies)).json()
    assert still["event_channel_id"] == call["id"]
    renamed = await _patch(client, root, admin, still, {"display_name": "Call (old)"})
    assert renamed.status_code == 200 and renamed.json()["event_channel_id"] == call["id"]
    same = await _patch(client, root, admin, renamed.json(), {"event_channel_id": call["id"]})
    assert same.status_code == 200  # holding it is fine
    other = await _event(client, root, admin, title="New call", event_channel_id=call["id"])
    assert other.status_code == 422 and other.json()["code"] == "channel_archived"
    restored = await client.patch(
        f"{root}/event-channels/{call['id']}",
        json={"archived": False},
        headers={**admin.headers, "If-Match": f'"{archived.json()["version"]}"'},
    )
    assert restored.status_code == 200 and restored.json()["archived"] is False

    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    audit = await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event "
        "WHERE command IN ('graph.create_node', 'graph.update_node')",
        None,
        ws,
    )
    keys = {(row["command"], k) for row in audit for k in row["field_keys"]}
    assert ("graph.create_node", "event_channel") in keys
    assert ("graph.update_node", "event_channel") in keys
    dumped = json.dumps([dict(r) for r in audit], default=str)
    assert call["id"] not in dumped and "Call with DGE" not in dumped
    assert on_call["event_channel_id"] == call["id"]


async def test_foreign_channel_ids_are_refused(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    stranger = await create_test_session("channels-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    foreign = await _channel(client, other_root, stranger, "Call")

    created = await _event(client, root, admin, event_channel_id=foreign["id"])
    assert created.status_code == 422 and created.json()["code"] == "unknown_channel"
    event = (await _event(client, root, admin)).json()
    patched = await _patch(client, root, admin, event, {"event_channel_id": foreign["id"]})
    assert patched.status_code == 422 and patched.json()["code"] == "unknown_channel"
    random_id = await _patch(client, root, admin, event, {"event_channel_id": str(uuid.uuid4())})
    assert random_id.status_code == 422 and random_id.json()["code"] == "unknown_channel"


async def test_octopilot_stages_channel_events_and_describes_them(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    email = await _channel(client, root, admin, "Email")
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Log the email",
        [
            {
                "kind": "create_event",
                "title": "Email about the budget",
                "date": "2026-12-03",
                "status": "confirmed",
                "channel": "email",
                "involves": ["Demo PM"],
            }
        ],
    )
    assert draft["items"][0]["node"]["event_channel_id"] == email["id"]
    page = (
        await client.get(f"{root}/nodes", params={"q": "Email about"}, headers=admin.cookies)
    ).json()
    assert page["items"] == []  # staged, not written
    await _apply(client, root, admin, draft)
    event_id = await _node_id(client, root, admin, "Email about the budget")
    node = (await client.get(f"{root}/nodes/{event_id}", headers=admin.cookies)).json()
    assert node["event_channel_id"] == email["id"]

    agent.script(
        use(("inspect_node", {"name": "Demo PM", "view": "overview"})),
        say("Demo PM emailed about the budget on 2026-12-03."),
    )
    answered = await chat(client, root, admin, "What happened with Demo PM?")
    assert answered.status_code == 200, answered.text
    facts = json.loads(agent.tool_results(len(agent.calls) - 1)[0]["content"])["facts"]
    assert any(
        "a confirmed email on 2026-12-03 (it took place)" in f["statement"] for f in facts
    ), facts

    clear = await _stage(
        client,
        agent,
        root,
        admin,
        "Remove the channel",
        [{"kind": "update_event", "name": "Email about the budget", "channel": "none"}],
    )
    assert clear["items"][0]["event_channel_id"] == "clear"
    await _apply(client, root, admin, clear)
    node = (await client.get(f"{root}/nodes/{event_id}", headers=admin.cookies)).json()
    assert node["event_channel_id"] is None

    # An unknown channel goes back to Claude as a tool error; nothing is staged.
    agent.queue.clear()
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Try",
                    "actions": [
                        {
                            "kind": "create_event",
                            "title": "Carrier pigeon",
                            "date": "2026-12-04",
                            "channel": "Pigeon",
                        }
                    ],
                },
            )
        ),
        say("Which channel?"),
    )
    before = len((await client.get(f"{root}/change-sets", headers=admin.cookies)).json())
    response = await chat(client, root, admin, "Log the pigeon")
    assert response.status_code == 200
    message = agent.tool_results(len(agent.calls) - 1)[0]
    assert message["is_error"] and "Pigeon" in message["content"]
    assert "Email" in message["content"]  # the valid channels are listed
    after = len((await client.get(f"{root}/change-sets", headers=admin.cookies)).json())
    assert after == before


async def test_channel_commands_are_not_ai_tools(agent: Scripted) -> None:
    from octopus.modules.ai.changes import PROPOSE_TOOL
    from octopus.modules.commands.policy import POLICY

    for name in ("create_event_channel", "update_event_channel", "reorder_event_channels"):
        assert POLICY[f"graph.{name}"].ai_exposure == "manual_only"
        assert POLICY[f"graph.{name}"].required_role == "admin"
    assert "event_channel" not in json.dumps(PROPOSE_TOOL)  # Claude names a channel; no IDs


# --- Migration: an "Interaction" type becomes events ------------------------------------------


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_0048", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


async def _convert(owner_db: OwnerDB) -> None:
    migration = _migration()
    async with owner_db.connect() as conn:
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY"))
        for statement in migration.CONVERSION_SQL:
            await conn.exec_driver_sql(statement)
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY"))


async def _post(client: AsyncClient, url: str, user: SignedInUser, body: dict[str, Any]) -> Any:
    r = await client.post(url, json=body, headers=user.headers)
    assert r.status_code == 201, r.text
    return r.json()


async def test_interaction_type_becomes_events_without_losing_data(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    admin = await create_test_session("interaction-admin@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    (event_type,) = [t for t in types if t["is_event"]]
    # The event type already has a "topic" of another datatype: the copy gets its own key.
    await _post(
        client,
        f"{root}/node-types/{event_type['id']}/properties",
        admin,
        {"key": "topic", "label": "Topic number", "datatype": "number"},
    )
    # People are records of the built-in Person type ("me" must be a person).
    (person_type,) = [t for t in types if t["is_person"]]
    interaction = await _post(
        client, f"{root}/node-types", admin, {"label": "Interaction", "has_notes": True}
    )
    await _post(
        client,
        f"{root}/node-types/{interaction['id']}/properties",
        admin,
        {"key": "topic", "label": "Topic", "datatype": "short_text", "required_for_complete": True},
    )
    takes_part = await _post(
        client,
        f"{root}/relationship-types",
        admin,
        {
            "key": "takes_part_in",
            "label": "Takes part in",
            "forward_label": "takes part in",
            "inverse_label": "has participant",
            "source_type_ids": [person_type["id"]],
            "target_type_ids": [interaction["id"]],
        },
    )
    sam = await _post(
        client, f"{root}/nodes", admin, {"node_type_key": person_type["key"], "display_name": "Sam"}
    )
    linked = await client.put(f"{root}/me/node", json={"node_id": sam["id"]}, headers=admin.headers)
    assert linked.status_code == 200, linked.text
    sebastian = await _post(
        client,
        f"{root}/nodes",
        admin,
        {"node_type_key": person_type["key"], "display_name": "Sebastian"},
    )
    talk = await _post(
        client,
        f"{root}/nodes",
        admin,
        {
            "node_type_key": interaction["key"],
            "display_name": "Sam and Sebastian on the budget",
            "properties": {"topic": {"state": "value", "value": "Budget"}},
            "aliases": ["Budget sync"],
        },
    )
    old = await _post(
        client,
        f"{root}/nodes",
        admin,
        {
            "node_type_key": interaction["key"],
            "display_name": "Old chat",
            "properties": {"topic": {"state": "value", "value": "Hiring"}},
        },
    )
    archived = await client.post(
        f"{root}/nodes/{old['id']}/archive", headers={**admin.headers, "If-Match": '"1"'}
    )
    assert archived.status_code == 200, archived.text
    for person in (sam, sebastian):
        await _post(
            client,
            f"{root}/relationships",
            admin,
            {
                "relationship_type_key": "takes_part_in",
                "source_id": person["id"],
                "target_id": talk["id"],
            },
        )
    note = await _post(client, f"{root}/nodes/{talk['id']}/notes", admin, {"body": "Went well."})

    # A second workspace without an Interaction type stays untouched.
    other = await create_test_session("interaction-other@synthetic.test")
    other_ws = uuid.UUID(await create_ws(client, other))
    other_root = f"/api/v1/workspaces/{other_ws}"
    partner = await _post(client, f"{other_root}/node-types", other, {"label": "Partner"})
    other_types_before = (
        await client.get(f"{other_root}/node-types", headers=other.cookies)
    ).json()

    await _convert(owner_db)
    await _convert(owner_db)  # idempotent: the archived type is never converted again

    node = (await client.get(f"{root}/nodes/{talk['id']}", headers=admin.cookies)).json()
    assert node["type"]["id"] == event_type["id"]
    assert node["event_status"] == "confirmed"
    assert node["starts_on"] == datetime.now(UTC).date().isoformat()  # its creation day
    assert node["display_name"] == "Sam and Sebastian on the budget"
    assert node["is_draft"] is False
    (topic_key,) = [k for k in node["properties"] if k.startswith("topic_")]
    assert node["properties"][topic_key]["value"] == "Budget"
    assert "topic" not in node["properties"]  # the event's own "topic" (a number) is untouched
    aliases = (await client.get(f"{root}/nodes/{talk['id']}", headers=admin.cookies)).json()
    assert aliases["aliases"] == ["Budget sync"]
    notes = (await client.get(f"{root}/nodes/{talk['id']}/notes", headers=admin.cookies)).json()
    assert [n["id"] for n in notes["items"]] == [note["id"]]
    rels = (
        await client.get(f"{root}/nodes/{talk['id']}/relationships", headers=admin.cookies)
    ).json()
    assert sorted(r["other"]["id"] for r in rels) == sorted([sam["id"], sebastian["id"]])
    archived_node = (await client.get(f"{root}/nodes/{old['id']}", headers=admin.cookies)).json()
    assert archived_node["type"]["id"] == event_type["id"]
    assert archived_node["lifecycle"] == "archived"

    # The relationship type now also allows events, so the links stay editable.
    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    (rt,) = await owner_db.fetch(
        "SELECT source_types, target_types FROM relationship_type WHERE id = :id",
        {"id": takes_part["id"]},
        ws,
    )
    assert {str(t) for t in rt["target_types"]} == {interaction["id"], event_type["id"]}
    (old_type,) = await owner_db.fetch(
        "SELECT archived_at FROM node_type WHERE id = :id", {"id": interaction["id"]}, ws
    )
    assert old_type["archived_at"] is not None  # archived, not deleted

    # One task per active converted record, assigned to the creator's own node.
    tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    dated = [t for t in tasks if t["title"].startswith("Give the date of")]
    assert [(t["title"], t["related_node_id"], t["assignee_id"]) for t in dated] == [
        ("Give the date of Sam and Sebastian on the budget", talk["id"], sam["id"])
    ]

    other_types_after = (await client.get(f"{other_root}/node-types", headers=other.cookies)).json()
    assert other_types_after == other_types_before
    assert any(t["id"] == partner["id"] for t in other_types_after)
    other_tasks = (await client.get(f"{other_root}/tasks", headers=other.cookies)).json()
    assert [t for t in other_tasks if t["kind"] != "pick_self_node"] == []


def test_import_maps_channel_names_case_insensitively_and_drops_unknown_ones() -> None:
    from types import SimpleNamespace
    from typing import cast

    from octopus.modules.bootstrap.plan import _dated  # pyright: ignore[reportPrivateUsage]

    call = uuid.uuid4()
    event = cast("Any", SimpleNamespace(is_event=True, is_milestone=False))
    milestone = cast("Any", SimpleNamespace(is_event=False, is_milestone=True))

    def cluster(channel: str | None) -> Any:
        return SimpleNamespace(starts_on=None, status="confirmed", channel=channel, important=False)

    assert _dated(event, cluster(" CALL "), {"call": call})["event_channel_id"] == str(call)
    assert "event_channel_id" not in _dated(event, cluster("Pigeon"), {"call": call})
    assert "event_channel_id" not in _dated(milestone, cluster("Call"), {"call": call})


def test_import_marks_an_event_important_only_when_the_text_does() -> None:
    from types import SimpleNamespace
    from typing import cast

    from octopus.modules.bootstrap.plan import _dated  # pyright: ignore[reportPrivateUsage]

    event = cast("Any", SimpleNamespace(is_event=True, is_milestone=False))
    milestone = cast("Any", SimpleNamespace(is_event=False, is_milestone=True))

    def cluster(important: bool) -> Any:
        return SimpleNamespace(starts_on=None, status=None, channel=None, important=important)

    assert _dated(event, cluster(True))["is_important"] is True
    assert "is_important" not in _dated(event, cluster(False))
    assert "is_important" not in _dated(milestone, cluster(True))


async def test_two_interaction_types_sharing_a_key_convert_without_clashing(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    admin = await create_test_session("interaction-twins@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    made: list[str] = []
    for body in ({"key": "interaction", "label": "Talk"}, {"label": "Interactions"}):
        node_type = await _post(client, f"{root}/node-types", admin, body)
        await _post(
            client,
            f"{root}/node-types/{node_type['id']}/properties",
            admin,
            {"key": "topic", "label": "Topic", "datatype": "short_text"},
        )
        node = await _post(
            client,
            f"{root}/nodes",
            admin,
            {
                "node_type_key": node_type["key"],
                "display_name": f"From {body['label']}",
                "properties": {"topic": {"state": "value", "value": body["label"]}},
            },
        )
        made.append(node["id"])
    await _convert(owner_db)
    values: set[str] = set()
    for node_id in made:
        node = (await client.get(f"{root}/nodes/{node_id}", headers=admin.cookies)).json()
        assert node["event_status"] == "confirmed"
        values.update(v["value"] for k, v in node["properties"].items() if k.startswith("topic"))
    assert values == {"Talk", "Interactions"}  # both kept, under distinct keys


async def test_change_set_apply_refuses_a_channel_archived_after_staging(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    chat_channel = await _channel(client, root, admin, "Chat")
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Log the chat",
        [
            {
                "kind": "create_event",
                "title": "Chat on hiring",
                "date": "2026-12-05",
                "status": "confirmed",
                "channel": "Chat",
            }
        ],
    )
    archived = await client.patch(
        f"{root}/event-channels/{chat_channel['id']}",
        json={"archived": True},
        headers={**admin.headers, "If-Match": f'"{chat_channel["version"]}"'},
    )
    assert archived.status_code == 200
    applied = await client.post(
        f"{root}/change-sets/{draft['id']}/apply",
        headers=admin.headers,
        json={"fingerprint": draft["fingerprint"], "approve": [i["id"] for i in draft["items"]]},
    )
    assert applied.status_code == 422 and "channel_archived" in applied.text, applied.text
    page = (
        await client.get(f"{root}/nodes", params={"q": "Chat on hiring"}, headers=admin.cookies)
    ).json()
    assert page["items"] == []  # nothing written
