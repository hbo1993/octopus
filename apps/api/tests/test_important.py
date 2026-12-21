"""Important events and notes: flagged through the usual commands (editor+, audit keys only) and
listed on the replay timeline, workspace-scoped."""

import json
import uuid
from typing import Any

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_ai_conversations import _seed, _viewer  # pyright: ignore[reportPrivateUsage]
from tests.test_events import _event, _node_id, _patch  # pyright: ignore[reportPrivateUsage]
from tests.test_notes import _add, _set_notes  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws


async def _timeline(client: AsyncClient, root: str, headers: dict[str, str], **params: Any) -> Any:
    return await client.get(f"{root}/timeline/important", params=params, headers=headers)


async def test_flags_are_set_and_cleared_through_commands_with_keys_only(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")

    event = (await _event(client, root, admin, is_important=True)).json()
    assert event["is_important"] is True
    plain = (await _event(client, root, admin, title="Weekly sync")).json()
    assert plain["is_important"] is False
    flagged = await _patch(client, root, admin, plain, {"is_important": True})
    assert flagged.status_code == 200 and flagged.json()["is_important"] is True
    cleared = await _patch(client, root, admin, flagged.json(), {"is_important": False})
    assert cleared.status_code == 200 and cleared.json()["is_important"] is False
    # Only event types take the flag.
    person = (await client.get(f"{root}/nodes/{pm}", headers=admin.cookies)).json()
    refused = await _patch(client, root, admin, person, {"is_important": True})
    assert refused.status_code == 422 and refused.json()["code"] == "event_not_enabled"
    assert person["is_important"] is False

    note = (await _add(client, root, admin, pm, important=True)).json()
    assert note["important"] is True
    toggled = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"important": False, "expected_version": note["version"]},
        headers=admin.headers,
    )
    assert toggled.status_code == 200 and toggled.json()["important"] is False
    assert toggled.json()["edited"] is False  # a flag is not a text edit

    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    audit = await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event WHERE command IN "
        "('graph.create_node', 'graph.update_node', 'graph.add_note', 'graph.update_note')",
        None,
        ws,
    )
    keys = {(row["command"], k) for row in audit for k in row["field_keys"]}
    assert ("graph.create_node", "is_important") in keys
    assert ("graph.update_node", "is_important") in keys
    assert ("graph.add_note", "important") in keys
    assert ("graph.update_note", "important") in keys
    assert "Weekly sync" not in json.dumps([dict(r) for r in audit], default=str)


async def test_viewers_cannot_flag(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    event = (await _event(client, root, admin)).json()
    note = (await _add(client, root, admin, pm)).json()
    viewer = await _viewer(client, root, admin)
    assert (await _patch(client, root, viewer, event, {"is_important": True})).status_code == 403
    denied = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"important": True, "expected_version": note["version"]},
        headers=viewer.headers,
    )
    assert denied.status_code == 403


async def test_timeline_lists_important_items_in_range_and_never_foreign_ones(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    kickoff = (
        await _event(
            client, root, admin, title="Kickoff", starts_on="2026-03-02", is_important=True
        )
    ).json()
    await _event(client, root, admin, title="Routine sync", starts_on="2026-03-03")
    note = (
        await _add(
            client, root, admin, pm, body="Signed the pilot scope.\nDetails later.", important=True
        )
    ).json()
    await _add(client, root, admin, pm, body="Not important.")

    viewer = await _viewer(client, root, admin)
    listed = await _timeline(client, root, viewer.cookies)
    assert listed.status_code == 200, listed.text
    items = listed.json()["items"]
    assert [(i["kind"], i["title"]) for i in items] == [
        ("event", "Kickoff"),
        ("note", "Signed the pilot scope."),
    ]
    assert items[0] == {
        "kind": "event",
        "id": kickoff["id"],
        "date": "2026-03-02",
        "title": "Kickoff",
        "record_id": kickoff["id"],
        "record_name": "Kickoff",
    }
    assert items[1]["id"] == note["id"] and items[1]["record_name"] == "Demo PM"
    ranged = await _timeline(
        client, root, admin.cookies, **{"from": "2026-03-01", "to": "2026-03-31"}
    )
    assert [i["title"] for i in ranged.json()["items"]] == ["Kickoff"]
    bad = await _timeline(client, root, admin.cookies, **{"from": "2026-04-01", "to": "2026-03-01"})
    assert bad.status_code == 422

    stranger = await create_test_session("important-stranger@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    assert (await _timeline(client, root, stranger.cookies)).status_code == 404
    assert (await _timeline(client, other_root, stranger.cookies)).json()["items"] == []
