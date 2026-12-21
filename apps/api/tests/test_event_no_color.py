"""Event types default to no colour ("none"); any node type may choose it."""

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.test_workspaces import create_ws


async def test_new_workspace_event_type_has_no_colour(client: AsyncClient) -> None:
    admin = await create_test_session("no-colour@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    (event_type,) = [t for t in types if t["is_event"]]
    assert event_type["color"] == "none"
    others = [t for t in types if not t["is_event"]]
    assert all(t["color"] != "none" for t in others)
