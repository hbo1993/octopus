"""Notes (ADR-0021): per-type, off by default; author, date and claim type; edits keep the previous
text as a revision while the audit records keys only; AI notes are staged, never written."""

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
from tests.test_events import _node_id  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

TEXT = "Prefers a short written brief before meetings; mentioned they coach youth football."


async def _type(client: AsyncClient, root: str, user: SignedInUser, key: str) -> dict[str, Any]:
    types = (await client.get(f"{root}/node-types", headers=user.cookies)).json()
    return next(t for t in types if t["key"] == key)


async def _set_notes(
    client: AsyncClient, root: str, user: SignedInUser, key: str, on: bool = True
) -> Any:
    node_type = await _type(client, root, user, key)
    return await client.patch(
        f"{root}/node-types/{node_type['id']}",
        json={"has_notes": on},
        headers={**user.headers, "If-Match": f'"{node_type["version"]}"'},
    )


async def _add(
    client: AsyncClient, root: str, user: SignedInUser, node_id: str, **body: Any
) -> Any:
    return await client.post(
        f"{root}/nodes/{node_id}/notes", json={"body": TEXT, **body}, headers=user.headers
    )


async def _notes(client: AsyncClient, root: str, user: SignedInUser, node_id: str) -> Any:
    return await client.get(f"{root}/nodes/{node_id}/notes", headers=user.cookies)


async def test_notes_are_off_by_default_and_enabled_per_type(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    project = await _type(client, root, admin, "project")
    assert project["has_notes"] is False
    # The built-in Person type always has notes; a project shows the per-type switch.
    pm = await _node_id(client, root, admin, "Service Operations")
    refused = await _add(client, root, admin, pm)
    assert refused.status_code == 422 and refused.json()["code"] == "notes_not_enabled"
    listed = (await _notes(client, root, admin, pm)).json()
    assert listed["enabled"] is False and listed["items"] == []
    assert "harmful" in listed["policy"]

    viewer = await _viewer(client, root, admin)
    assert (await _set_notes(client, root, viewer, "project")).status_code == 403  # admin only
    assert (await _set_notes(client, root, admin, "project")).status_code == 200
    added = await _add(client, root, admin, pm)
    assert added.status_code == 201, added.text
    assert (await _notes(client, root, admin, pm)).json()["enabled"] is True

    # Turning notes off hides them without deleting them.
    assert (await _set_notes(client, root, admin, "project", False)).status_code == 200
    assert (await _notes(client, root, admin, pm)).json()["items"] == []
    assert (await _set_notes(client, root, admin, "project")).status_code == 200
    assert len((await _notes(client, root, admin, pm)).json()["items"]) == 1


async def test_a_note_records_author_date_and_claim_type_and_edits_keep_revisions(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    note = (await _add(client, root, admin, pm)).json()
    assert note["claim_type"] == "observation" and note["personal"] is False
    assert note["author"]["id"] == str(admin.user_id) and note["created_at"]
    assert note["edited"] is False
    assumption = await _add(client, root, admin, pm, claim_type="assumption", personal=True)
    assert assumption.json()["claim_type"] == "assumption" and assumption.json()["personal"]
    bad = await _add(client, root, admin, pm, claim_type="assessment")
    assert bad.status_code == 422

    edited = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"body": "Prefers a call first.", "claim_type": "fact", "expected_version": 1},
        headers=admin.headers,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["body"] == "Prefers a call first." and edited.json()["edited"] is True
    stale = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"body": "Again", "expected_version": 1},
        headers=admin.headers,
    )
    assert stale.status_code == 409

    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    revisions = await owner_db.fetch(
        "SELECT body, claim_type FROM node_note_revision WHERE note_id = :id",
        {"id": uuid.UUID(note["id"])},
        ws,
        admin.user_id,
    )
    assert [(r["body"], r["claim_type"]) for r in revisions] == [(TEXT, "observation")]
    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command IN ('graph.add_note', 'graph.update_note')",
        None,
        ws,
    )
    assert {k for row in audit for k in row["field_keys"]} >= {"body", "claim_type", "personal"}
    dumped = json.dumps([dict(row) for row in audit], default=str)
    assert "youth football" not in dumped and "call first" not in dumped  # keys, never values

    # Search finds the node by its note text.
    page = (
        await client.get(f"{root}/nodes", params={"q": "youth football"}, headers=admin.cookies)
    ).json()
    assert [n["display_name"] for n in page["items"]] == ["Demo PM"]


async def test_viewers_read_but_cannot_write_and_foreign_notes_do_not_exist(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    note = (await _add(client, root, admin, pm)).json()
    viewer = await _viewer(client, root, admin)
    assert len((await _notes(client, root, viewer, pm)).json()["items"]) == 1
    assert (await _add(client, root, viewer, pm)).status_code == 403
    denied = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"body": "x", "expected_version": 1},
        headers=viewer.headers,
    )
    assert denied.status_code == 403

    stranger = await create_test_session("notes-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    assert (await _notes(client, other_root, stranger, pm)).status_code == 404
    assert (await _notes(client, root, stranger, pm)).status_code == 404
    foreign = await client.patch(
        f"{other_root}/notes/{note['id']}",
        json={"body": "x", "expected_version": 1},
        headers=stranger.headers,
    )
    assert foreign.status_code == 404
    assert (await _add(client, other_root, stranger, pm)).status_code == 404


async def test_ai_notes_are_staged_then_cited_with_author_and_date(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Note the brief preference",
        [{"kind": "add_note", "name": "Demo PM", "text": TEXT, "personal": True}],
    )
    (item,) = draft["items"]
    assert item["action"] == "create_note" and item["claim_type"] == "observation"
    assert (await _notes(client, root, admin, pm)).json()["items"] == []  # staged, not written
    applied = await _apply(client, root, admin, draft)
    (note,) = (await _notes(client, root, admin, pm)).json()["items"]
    assert note["body"] == TEXT and note["author"]["id"] == str(admin.user_id)

    agent.script(
        use(("inspect_node", {"name": "Demo PM", "view": "overview"})),
        say("A colleague noted they prefer a short brief."),
    )
    answered = await chat(client, root, admin, "How should I approach Demo PM?")
    assert answered.status_code == 200, answered.text
    facts = json.loads(agent.tool_results(len(agent.calls) - 1)[0]["content"])["facts"]
    (cited,) = [f for f in facts if "youth football" in f["statement"]]
    day = note["created_at"][:10]
    assert f"by {note['author']['display_name']} on {day}" in cited["statement"]
    assert "Notes hold useful information" in agent.calls[-1]["system"]

    undo = await client.post(
        f"{root}/change-sets/{draft['id']}/undo",
        json={"fingerprint": applied["undo_fingerprint"]},
        headers=admin.headers,
    )
    assert undo.status_code == 200, undo.text
    assert (await _notes(client, root, admin, pm)).json()["items"] == []  # archived, not deleted


async def test_ai_cannot_note_a_type_without_notes(client: AsyncClient, agent: Scripted) -> None:
    root, admin = await _seed(client)
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Note the project",
                    "actions": [{"kind": "add_note", "name": "Education Ontology", "text": "x"}],
                },
            )
        ),
        say("Notes are not on for projects."),
    )
    response = await chat(client, root, admin, "Note something on the project")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] != "draft"
    result = agent.tool_results(len(agent.calls) - 1)[0]["content"]
    assert "notes_not_enabled" in result or "Notes are not turned on" in result


async def test_deleting_a_node_previews_and_fences_its_notes(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    await _set_notes(client, root, admin, "person")
    pm = await _node_id(client, root, admin, "Demo PM")
    preview = (await client.get(f"{root}/nodes/{pm}/impact", headers=admin.cookies)).json()
    assert preview["note_count"] == 0
    note = (await _add(client, root, admin, pm)).json()  # added after the preview
    node = (await client.get(f"{root}/nodes/{pm}", headers=admin.cookies)).json()
    stale = await client.post(
        f"{root}/nodes/{pm}/delete",
        json={"confirm_fingerprint": preview["fingerprint"]},
        headers={**admin.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert stale.status_code == 409 and stale.json()["code"] == "preview_stale"
    fresh = (await client.get(f"{root}/nodes/{pm}/impact", headers=admin.cookies)).json()
    assert fresh["note_count"] == 1
    deleted = await client.post(
        f"{root}/nodes/{pm}/delete",
        json={"confirm_fingerprint": fresh["fingerprint"]},
        headers={**admin.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert deleted.status_code == 200, deleted.text
    gone = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"body": "x", "expected_version": 1},
        headers=admin.headers,
    )
    assert gone.status_code == 404


async def test_removed_notes_and_disabled_types_are_refused_and_not_searched(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    assert (await _set_notes(client, root, admin, "project")).status_code == 200
    pm = await _node_id(client, root, admin, "Service Operations")  # Person notes stay on
    note = (await _add(client, root, admin, pm)).json()
    removed = await client.post(
        f"{root}/notes/{note['id']}/archive", json={"expected_version": 1}, headers=admin.headers
    )
    assert removed.status_code == 200, removed.text
    edit = await client.patch(
        f"{root}/notes/{note['id']}",
        json={"body": "x", "expected_version": 2},
        headers=admin.headers,
    )
    assert edit.status_code == 422 and edit.json()["code"] == "note_archived"

    await _add(client, root, admin, pm, body="Unique marker zebra")
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Note it",
        [
            {
                "kind": "add_note",
                "name": "Service Operations",
                "text": "Staged before notes were turned off",
            }
        ],
    )
    await _set_notes(client, root, admin, "project", False)
    found = await client.get(f"{root}/nodes", params={"q": "zebra"}, headers=admin.cookies)
    assert found.json()["items"] == []  # notes of a type with notes off are not searched
    applied = await client.post(
        f"{root}/change-sets/{draft['id']}/apply",
        json={"fingerprint": draft["fingerprint"]},
        headers=admin.headers,
    )
    assert applied.status_code in (409, 422), applied.text  # never written
    await _set_notes(client, root, admin, "project")
    bodies = [n["body"] for n in (await _notes(client, root, admin, pm)).json()["items"]]
    assert bodies == ["Unique marker zebra"]
