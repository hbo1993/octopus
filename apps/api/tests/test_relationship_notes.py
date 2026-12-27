"""Notes on relationships: members read, editors write, the audit records keys only, foreign
relationships do not exist, and deleting the relationship takes its notes with it."""

import json
import uuid
from typing import Any

from httpx import AsyncClient

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_ai_conversations import (  # pyright: ignore[reportPrivateUsage]
    _seed,
    _viewer,
)
from tests.test_events import _node_id  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

TEXT = "Agreed during the kick-off; renewed every quarter."


async def _a_relationship(client: AsyncClient, root: str, user: SignedInUser) -> dict[str, Any]:
    pm = await _node_id(client, root, user, "Demo PM")
    rows = (await client.get(f"{root}/nodes/{pm}/relationships", headers=user.cookies)).json()
    return rows[0]


async def _add(
    client: AsyncClient, root: str, user: SignedInUser, rel_id: str, body: str = TEXT
) -> Any:
    return await client.post(
        f"{root}/relationships/{rel_id}/notes",
        json={"body": body, "claim_type": "fact"},
        headers=user.headers,
    )


async def test_relationship_notes_round_trip_with_keys_only_audit(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _seed(client)
    rel = await _a_relationship(client, root, admin)
    added = await _add(client, root, admin, rel["id"])
    assert added.status_code == 201, added.text
    note = added.json()
    assert note["body"] == TEXT and note["claim_type"] == "fact"
    assert note["author"]["id"] == str(admin.user_id)

    listed = await client.get(f"{root}/relationships/{rel['id']}/notes", headers=admin.cookies)
    assert [n["id"] for n in listed.json()["items"]] == [note["id"]]

    stale = await client.post(
        f"{root}/relationship-notes/{note['id']}/archive",
        json={"expected_version": 9},
        headers=admin.headers,
    )
    assert stale.status_code == 409
    removed = await client.post(
        f"{root}/relationship-notes/{note['id']}/archive",
        json={"expected_version": note["version"]},
        headers=admin.headers,
    )
    assert removed.status_code == 200, removed.text
    after = await client.get(f"{root}/relationships/{rel['id']}/notes", headers=admin.cookies)
    assert after.json()["items"] == []

    ws = uuid.UUID(root.rsplit("/", 1)[-1])
    audit = await owner_db.fetch(
        "SELECT * FROM audit_event WHERE command IN "
        "('graph.add_relationship_note', 'graph.archive_relationship_note')",
        None,
        ws,
    )
    assert len(audit) == 2
    assert {k for row in audit for k in row["field_keys"]} == {"body", "claim_type", "lifecycle"}
    assert "kick-off" not in json.dumps([dict(row) for row in audit], default=str)


async def test_viewers_read_only_and_foreign_relationship_notes_do_not_exist(
    client: AsyncClient,
) -> None:
    root, admin = await _seed(client)
    rel = await _a_relationship(client, root, admin)
    note = (await _add(client, root, admin, rel["id"])).json()
    viewer = await _viewer(client, root, admin)
    read = await client.get(f"{root}/relationships/{rel['id']}/notes", headers=viewer.cookies)
    assert len(read.json()["items"]) == 1
    assert (await _add(client, root, viewer, rel["id"])).status_code == 403
    denied = await client.post(
        f"{root}/relationship-notes/{note['id']}/archive",
        json={"expected_version": note["version"]},
        headers=viewer.headers,
    )
    assert denied.status_code == 403

    stranger = await create_test_session("rel-notes-foreign@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, stranger)}"
    assert (
        await client.get(f"{other_root}/relationships/{rel['id']}/notes", headers=stranger.cookies)
    ).status_code == 404
    assert (
        await client.get(f"{root}/relationships/{rel['id']}/notes", headers=stranger.cookies)
    ).status_code == 404
    assert (await _add(client, other_root, stranger, rel["id"])).status_code == 404
    foreign = await client.post(
        f"{other_root}/relationship-notes/{note['id']}/archive",
        json={"expected_version": note["version"]},
        headers=stranger.headers,
    )
    assert foreign.status_code == 404


async def test_a_delete_confirmed_before_a_new_note_is_refused(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    rel = await _a_relationship(client, root, admin)  # the version the confirmation was shown at
    assert (await _add(client, root, admin, rel["id"])).status_code == 201
    stale = await client.post(
        f"{root}/relationships/{rel['id']}/delete",
        json={"confirm": True},
        headers={**admin.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert stale.status_code in (409, 412), stale.text
    still = await client.get(f"{root}/relationships/{rel['id']}/notes", headers=admin.cookies)
    assert len(still.json()["items"]) == 1


async def test_notes_cannot_be_added_to_an_archived_relationship(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    rel = await _a_relationship(client, root, admin)
    archived = await client.post(
        f"{root}/relationships/{rel['id']}/archive",
        headers={**admin.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert archived.status_code == 200, archived.text
    refused = await _add(client, root, admin, rel["id"])
    assert refused.status_code == 422 and refused.json()["code"] == "relationship_archived"


async def test_deleting_a_relationship_removes_its_notes(client: AsyncClient) -> None:
    root, admin = await _seed(client)
    rel = await _a_relationship(client, root, admin)
    assert (await _add(client, root, admin, rel["id"])).status_code == 201
    rel = (await client.get(f"{root}/relationships/{rel['id']}", headers=admin.cookies)).json()
    deleted = await client.post(
        f"{root}/relationships/{rel['id']}/delete",
        json={"confirm": True},
        headers={**admin.headers, "If-Match": f'"{rel["version"]}"'},
    )
    assert deleted.status_code in (200, 204), deleted.text
    gone = await client.get(f"{root}/relationships/{rel['id']}/notes", headers=admin.cookies)
    assert gone.status_code == 404
