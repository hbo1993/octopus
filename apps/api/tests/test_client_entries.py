"""Client entries (ADR-0022): workspace-level client information, captured at creation and edited
later. Editors change them through one set of commands; the audit records keys, never text; the AI
reads and cites them and proposes changes only as Change Sets."""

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
    finish,
    use,
)
from tests.test_ai_conversations import agent as agent
from tests.test_workspaces import create_ws

RULES = "No contact with the regulator without the sponsor present. Weekly status on Mondays."


def _ws(root: str) -> uuid.UUID:
    return uuid.UUID(root.rsplit("/", 1)[-1])


async def _entries(client: AsyncClient, root: str, user: SignedInUser) -> Any:
    return await client.get(f"{root}/client-entries", headers=user.cookies)


async def _add(client: AsyncClient, root: str, user: SignedInUser, **body: Any) -> Any:
    return await client.post(
        f"{root}/client-entries",
        json={"title": "Rules of engagement", "body": RULES, **body},
        headers=user.headers,
    )


async def test_a_workspace_is_created_with_or_without_client_entries(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    alice = await create_test_session("client-creator@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, alice)}"
    assert (await _entries(client, root, alice)).json() == []

    created = await client.post(
        "/api/v1/workspaces",
        json={
            "name": "With client context",
            "client_entries": [
                {
                    "title": "Engagement overview",
                    "body": "Twelve-week discovery.",
                    "claim_type": "fact",
                },
                {"title": "Rules of engagement", "body": RULES},
            ],
        },
        headers=alice.headers,
    )
    assert created.status_code == 201, created.text
    root = f"/api/v1/workspaces/{created.json()['id']}"
    entries = (await _entries(client, root, alice)).json()
    assert [(e["title"], e["claim_type"], e["position"]) for e in entries] == [
        ("Engagement overview", "fact", 0),
        ("Rules of engagement", "observation", 1),
    ]
    assert all(e["author"]["id"] == str(alice.user_id) for e in entries)
    # Each entry has its own audit event, as when it is added later.
    audit = await owner_db.fetch(
        "SELECT command FROM audit_event WHERE command = 'client.add_entry'", None, _ws(root)
    )
    assert len(audit) == 2

    invalid = await client.post(
        "/api/v1/workspaces",
        json={
            "name": "Bad entry",
            "client_entries": [{"title": "", "body": "x"}],
        },
        headers=alice.headers,
    )
    assert invalid.status_code == 422  # nothing is created with an invalid entry


async def test_editors_add_edit_move_and_archive_and_the_audit_keeps_keys_only(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    first = (await _add(client, root, admin)).json()
    assert first["claim_type"] == "observation" and first["edited"] is False
    assert first["author"]["id"] == str(admin.user_id) and first["created_at"]
    second = (
        await _add(client, root, admin, title="Sponsor priorities", body="Cost first.")
    ).json()
    assert (await _add(client, root, admin, claim_type="assessment")).status_code == 422

    edited = await client.patch(
        f"{root}/client-entries/{first['id']}",
        json={"body": "Weekly status on Tuesdays.", "claim_type": "fact", "expected_version": 1},
        headers=admin.headers,
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["edited"] is True and edited.json()["claim_type"] == "fact"
    stale = await client.patch(
        f"{root}/client-entries/{first['id']}",
        json={"body": "Again", "expected_version": 1},
        headers=admin.headers,
    )
    assert stale.status_code == 409

    moved = await client.patch(
        f"{root}/client-entries/{second['id']}",
        json={"position": 0, "expected_version": 1},
        headers=admin.headers,
    )
    assert moved.status_code == 200, moved.text
    titles = [e["title"] for e in (await _entries(client, root, admin)).json()]
    assert titles == ["Sponsor priorities", "Rules of engagement"]

    archived = await client.post(
        f"{root}/client-entries/{first['id']}/archive",
        json={"expected_version": 2},
        headers=admin.headers,
    )
    assert archived.status_code == 200, archived.text
    assert archived.json()["archived"] is True
    listed = (await _entries(client, root, admin)).json()
    assert [(e["title"], e["position"]) for e in listed] == [("Sponsor priorities", 0)]
    refused = await client.patch(
        f"{root}/client-entries/{first['id']}",
        json={"body": "x", "expected_version": 3},
        headers=admin.headers,
    )
    assert refused.status_code == 422 and refused.json()["code"] == "client_entry_archived"

    ws = _ws(root)
    revisions = await owner_db.fetch(
        "SELECT body, claim_type FROM client_entry_revision WHERE entry_id = :id",
        {"id": uuid.UUID(first["id"])},
        ws,
        admin.user_id,
    )
    assert [(r["body"], r["claim_type"]) for r in revisions] == [(RULES, "observation")]
    kept = await owner_db.fetch(
        "SELECT lifecycle FROM client_entry WHERE id = :id", {"id": uuid.UUID(first["id"])}, ws
    )
    assert [r["lifecycle"] for r in kept] == ["archived"]  # archived, not deleted
    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command LIKE 'client.%'", None, ws
    )
    assert {row["command"] for row in audit} == {
        "client.add_entry",
        "client.update_entry",
        "client.archive_entry",
    }
    assert {k for row in audit for k in row["field_keys"]} >= {"body", "claim_type", "position"}
    dumped = json.dumps([dict(row) for row in audit], default=str)
    assert "regulator" not in dumped and "Tuesdays" not in dumped  # keys, never values


async def test_viewers_read_but_cannot_change_and_foreign_entries_do_not_exist(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    entry = (await _add(client, root, admin)).json()
    viewer = await _viewer(client, root, admin)
    assert [e["id"] for e in (await _entries(client, root, viewer)).json()] == [entry["id"]]
    assert (await _add(client, root, viewer)).status_code == 403
    denied = await client.patch(
        f"{root}/client-entries/{entry['id']}",
        json={"body": "x", "expected_version": 1},
        headers=viewer.headers,
    )
    assert denied.status_code == 403
    archive = await client.post(
        f"{root}/client-entries/{entry['id']}/archive",
        json={"expected_version": 1},
        headers=viewer.headers,
    )
    assert archive.status_code == 403

    stranger = await create_test_session("client-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    assert (await _entries(client, other_root, stranger)).json() == []
    assert (await _entries(client, root, stranger)).status_code == 404
    foreign = await client.patch(
        f"{other_root}/client-entries/{entry['id']}",
        json={"body": "x", "expected_version": 1},
        headers=stranger.headers,
    )
    assert foreign.status_code == 404
    foreign_archive = await client.post(
        f"{other_root}/client-entries/{entry['id']}/archive",
        json={"expected_version": 1},
        headers=stranger.headers,
    )
    assert foreign_archive.status_code == 404


async def test_ai_entries_are_staged_then_applied_and_undone(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Record the rules of engagement",
        [{"kind": "add_client_entry", "title": "Rules of engagement", "text": RULES}],
    )
    (item,) = draft["items"]
    assert item["action"] == "create_client_entry" and item["claim_type"] == "observation"
    assert (await _entries(client, root, admin)).json() == []  # staged, not written
    applied = await _apply(client, root, admin, draft)
    (entry,) = (await _entries(client, root, admin)).json()
    assert entry["body"] == RULES and entry["author"]["id"] == str(admin.user_id)
    undo_add = await client.post(
        f"{root}/change-sets/{draft['id']}/undo",
        json={"fingerprint": applied["undo_fingerprint"]},
        headers=admin.headers,
    )
    assert undo_add.status_code == 200, undo_add.text
    assert (await _entries(client, root, admin)).json() == []  # archived, not deleted

    entry = (await _add(client, root, admin)).json()
    edit = await _stage(
        client,
        agent,
        root,
        admin,
        "Status moves to Tuesday",
        [
            {
                "kind": "edit_client_entry",
                "entry_title": "rules of engagement",
                "text": "Weekly status on Tuesdays.",
                "claim_type": "fact",
            }
        ],
    )
    (change,) = edit["items"]
    assert change["action"] == "update_client_entry" and change["entry_id"] == entry["id"]
    assert edit["labels"]["client_entries"][entry["id"]]["body"] == RULES  # shown as before
    assert (await _entries(client, root, admin)).json()[0]["body"] == RULES  # not written yet
    edited = await _apply(client, root, admin, edit)
    assert (await _entries(client, root, admin)).json()[0]["body"] == "Weekly status on Tuesdays."

    undo_edit = await client.post(
        f"{root}/change-sets/{edit['id']}/undo",
        json={"fingerprint": edited["undo_fingerprint"]},
        headers=admin.headers,
    )
    assert undo_edit.status_code == 200, undo_edit.text
    (restored,) = (await _entries(client, root, admin)).json()
    assert (restored["body"], restored["claim_type"]) == (RULES, "observation")


async def test_the_ai_answer_cites_the_client_entry_it_used(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    entry = (await _add(client, root, admin)).json()
    agent.script(
        use(("get_client_context", {})),
        finish("Never contact the regulator alone: [the rules of engagement](cite:0) say so."),
    )
    response = await chat(client, root, admin, "Can I call the regulator directly?")
    assert response.status_code == 200, response.text
    answer = response.json()["answer"]
    assert answer["summary"].endswith("[the rules of engagement](cite:0) say so.")
    ((citation,),) = [f["citations"] for f in answer["findings"]]
    assert citation["kind"] == "client_entry" and citation["id"] == entry["id"]
    assert citation["focus_node_id"] is None
    author = entry["author"]["display_name"]
    assert citation["label"] == f"Rules of engagement, by {author}"
    facts = json.loads(agent.tool_results(1)[0]["content"])["facts"]
    assert f"“Rules of engagement” by {author}" in facts[0]["statement"]
    assert "Client entries (get_client_context)" in agent.calls[-1]["system"]


async def test_ai_cannot_edit_an_entry_it_cannot_identify(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Edit",
                    "actions": [
                        {"kind": "edit_client_entry", "entry_title": "Nothing", "text": "x"}
                    ],
                },
            )
        ),
        finish("There is no such entry."),
    )
    response = await chat(client, root, admin, "Change the Nothing entry")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] != "draft"
    assert "client_entry_not_found" in agent.tool_results(len(agent.calls) - 1)[0]["content"] or (
        "couldn't identify one client entry"
        in agent.tool_results(len(agent.calls) - 1)[0]["content"]
    )


async def test_ai_never_rewrites_text_it_saw_shortened_and_reads_one_entry_by_title(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    long_text = "Background. " * 300  # longer than the copy Claude sees
    long = (await _add(client, root, admin, title="History", body=long_text)).json()
    agent.script(
        use(("get_client_context", {"title": "history"})),
        use(
            (
                "propose_changes",
                {
                    "title": "Append",
                    "actions": [
                        {"kind": "edit_client_entry", "entry_title": "History", "text": "x"}
                    ],
                },
            )
        ),
        finish("It is too long to rewrite here."),
    )
    response = await chat(client, root, admin, "Add a line to the history entry")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] != "draft"
    read = json.loads(agent.tool_results(1)[0]["content"])
    assert read["truncated"] is True and "shortened" in read["facts"][0]["statement"]
    refused = agent.tool_results(2)[0]["content"]
    assert "client_entry_too_long" in refused or "too long to rewrite" in refused
    assert (await _entries(client, root, admin)).json()[0]["body"] == long["body"]

    # Changing only the claim type of a long entry is still allowed.
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Mark as fact",
        [{"kind": "edit_client_entry", "entry_title": "History", "claim_type": "fact"}],
    )
    assert draft["items"][0]["body"] is None


async def test_ai_title_lookup_and_staging_stay_in_the_workspace(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    other_admin = await create_test_session("client-other@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, other_admin)}"
    foreign = (await _add(client, other_root, other_admin)).json()  # same title elsewhere
    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Edit",
                    "actions": [
                        {
                            "kind": "edit_client_entry",
                            "entry_title": "Rules of engagement",
                            "text": "x",
                        }
                    ],
                },
            )
        ),
        finish("No such entry here."),
    )
    response = await chat(client, root, admin, "Change the rules of engagement")
    assert response.json()["kind"] != "draft"  # the other workspace's entry never matches

    staged = await client.post(
        f"{root}/change-sets",
        json={
            "title": "Foreign",
            "items": [
                {
                    "id": str(uuid.uuid4()),
                    "action": "update_client_entry",
                    "entry_id": foreign["id"],
                    "version": 1,
                    "body": "x",
                }
            ],
        },
        headers=admin.headers,
    )
    assert staged.status_code == 404, staged.text
    assert (await _entries(client, other_root, other_admin)).json()[0]["body"] == RULES


async def test_creation_takes_at_most_twenty_entries(client: AsyncClient) -> None:
    alice = await create_test_session("client-many@synthetic.test")
    too_many = await client.post(
        "/api/v1/workspaces",
        json={
            "name": "Too many",
            "client_entries": [{"title": f"Entry {i}", "body": "x"} for i in range(21)],
        },
        headers=alice.headers,
    )
    assert too_many.status_code == 422


async def test_ai_finds_the_section_from_a_close_title_and_never_duplicates_one(
    client: AsyncClient, agent: Scripted
) -> None:
    """Octopilot picks the section itself: a close title is enough, and a second section with an
    existing title is refused so it extends the one there (product owner, 2027-01-02)."""
    root, admin = await _seed(client)
    entry = (await _add(client, root, admin)).json()
    edit = await _stage(
        client,
        agent,
        root,
        admin,
        "Status moves to Tuesday",
        [{"kind": "edit_client_entry", "entry_title": "Rules", "text": "Status on Tuesdays."}],
    )
    (change,) = edit["items"]
    assert change["action"] == "update_client_entry" and change["entry_id"] == entry["id"]

    agent.script(
        use(
            (
                "propose_changes",
                {
                    "title": "Add",
                    "actions": [
                        {"kind": "add_client_entry", "title": "Rules of Engagement!", "text": "x"}
                    ],
                },
            )
        ),
        finish("That section exists."),
    )
    response = await chat(client, root, admin, "Add a rules of engagement section")
    assert response.status_code == 200, response.text
    assert response.json()["kind"] != "draft"
    result = agent.tool_results(len(agent.calls) - 1)[0]["content"]
    assert "already has a section “Rules of engagement”" in result
