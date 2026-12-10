"""DGE seeding is atomic, workspace-scoped and reserved for synthetic workspace admins."""

import asyncio
from uuid import UUID

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


async def test_seed_demo_is_scoped_and_replay_safe(client: AsyncClient, owner_db: OwnerDB) -> None:
    admin = await create_test_session("dge-admin@synthetic.test")
    editor = await create_test_session("dge-editor@synthetic.test")
    ws = await create_ws(client, admin)
    base = f"/api/v1/workspaces/{ws}"
    membership = await client.post(
        f"{base}/members",
        headers=admin.headers,
        json={"email": editor.email, "role": "editor", "reason": "Synthetic seed test"},
    )
    assert membership.status_code == 201, membership.text
    assert (await client.post(f"{base}/demo-seed", headers=editor.headers)).status_code == 403
    assert (await client.post(f"{base}/demo-seed", headers=admin.cookies)).status_code == 403

    results = await asyncio.gather(
        *(client.post(f"{base}/demo-seed", headers=admin.headers) for _ in range(2))
    )
    assert [result.status_code for result in results] == [200, 200], [r.text for r in results]
    assert results[0].json() == results[1].json()
    focus = results[0].json()["focus_node_id"]
    center = await client.get(f"{base}/nodes/{focus}", headers=editor.cookies)
    assert center.json()["display_name"] == "Education Ontology"
    hits = await client.get(
        f"{base}/nodes", params={"q": "Delivery Engineer"}, headers=editor.cookies
    )
    assert [node["display_name"] for node in hits.json()["items"]] == ["Demo FDE A"]
    audits = await owner_db.fetch(
        "SELECT target_ids FROM audit_event WHERE command = 'workspace.seed_demo'",
        workspace_id=UUID(ws),
    )
    assert [event["target_ids"] for event in audits] == [[UUID(focus)]]

    other = await create_ws(client, admin, "Other demo workspace")
    other_base = f"/api/v1/workspaces/{other}"
    assert (await client.post(f"{other_base}/demo-seed", headers=editor.headers)).status_code == 404
    assert (
        await client.get(f"{other_base}/nodes/{focus}", headers=admin.cookies)
    ).status_code == 404
    populated = await client.post(
        f"{other_base}/node-types", headers=admin.headers, json={"label": "Existing type"}
    )
    assert populated.status_code == 201
    assert (await client.post(f"{other_base}/demo-seed", headers=admin.headers)).status_code == 409
    types = await client.get(f"{other_base}/node-types", headers=admin.cookies)
    assert [node_type["label"] for node_type in types.json()] == ["Existing type"]

    real = await owner_db.insert_workspace("Real flag fixture", admin.user_id, data_flag="real")
    refused = await client.post(f"/api/v1/workspaces/{real}/demo-seed", headers=admin.headers)
    assert refused.status_code == 403, refused.text
