"""Timeline chat reads individual steps and uses the requesting session's sign-in baseline."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import Env
from tests.test_relationships import env as env
from tests.test_workspaces import create_ws


async def test_timeline_replays_same_day_reversals_and_follows_up(env: Env) -> None:
    person = await env.node_type("Person")
    today = datetime.now(UTC).date()
    older = today - timedelta(days=2)
    created = await env.client.post(
        f"{env.root}/nodes",
        headers=env.admin.headers,
        json={
            "node_type_key": person["key"],
            "display_name": "Earlier Contact",
            "starts_on": str(older),
        },
    )
    assert created.status_code == 201, created.text
    contact = created.json()
    target = await env.node(person["key"], "Project Lead")
    kind = await env.rel_type()
    relation = await env.create(kind["key"], contact["id"], target["id"])
    assert relation.status_code == 201, relation.text
    edge = relation.json()
    archived = await env.act(edge, "archive")
    restored = await env.act(archived.json(), "restore")
    assert restored.status_code == 200, restored.text

    async def ask(request: str, **context: object):
        response = await env.client.post(
            f"{env.root}/ai/chat",
            headers=env.viewer.headers,
            json={"request": request, "request_id": str(uuid4()), **context},
        )
        assert response.status_code == 200, response.text
        return response.json()

    answer = await ask(f"What changed on {today:%B} {today.day}?")
    assert answer["kind"] == "timeline"
    assert "disappeared and later reappeared" in answer["message"]
    changes = [change for change in answer["changes"] if change["id"] == edge["id"]]
    assert [change["action"] for change in changes] == ["added", "removed", "added"]
    assert changes[0]["at"] == edge["created_at"]
    removed = changes[1]
    assert datetime.fromisoformat(removed["view_at"]) < datetime.fromisoformat(removed["at"])
    recap_path = f"{env.root}/ai/timeline/recap"
    recap = await env.client.get(recap_path, headers=env.viewer.cookies, params={"day": str(today)})
    assert recap.status_code == 200, recap.text
    assert recap.headers["cache-control"] == "no-store"
    assert recap.json() == answer
    history = await env.client.get(f"{env.root}/ai/chat/history", headers=env.viewer.cookies)
    assert history.json()["turns"] == []
    stranger = await create_test_session("timeline-stranger@synthetic.test")
    denied = await env.client.get(recap_path, headers=stranger.cookies, params={"day": str(today)})
    assert denied.status_code == 404
    earlier = await ask("What changed just before that?", timeline_before=answer["previous_before"])
    assert [(change["action"], change["label"]) for change in earlier["changes"]] == [
        ("added", "Earlier Contact")
    ]


async def test_last_login_is_private_and_stable_for_each_session(env: Env) -> None:
    person = await env.node_type("Person")

    async def recap(actor: SignedInUser, root: str = env.root):
        response = await env.client.post(
            f"{root}/ai/chat",
            headers=actor.headers,
            json={"request": "What changed since my last login?", "request_id": str(uuid4())},
        )
        assert response.status_code == 200, response.text
        return response.json()

    first = await recap(env.admin)
    assert first["kind"] == "clarification"
    before = await env.node(person["key"], "Between sign-ins")
    backdated = await env.client.post(
        f"{env.root}/nodes",
        headers=env.admin.headers,
        json={
            "node_type_key": person["key"],
            "display_name": "Backdated contact",
            "starts_on": "2020-01-01",
        },
    )
    assert backdated.status_code == 201, backdated.text
    second = await create_test_session(env.admin.email)
    third = await create_test_session(env.admin.email)
    second_result = await recap(second)
    assert second_result["kind"] == "timeline"
    assert ("added", before["display_name"]) in [
        (change["action"], change["label"]) for change in second_result["changes"]
    ]
    assert ("recorded", "Backdated contact") in [
        (change["action"], change["label"]) for change in second_result["changes"]
    ]
    assert (await recap(third))["changes"] == []
    assert (await recap(env.editor))["kind"] == "clarification"
    other = await create_ws(env.client, second)
    assert (await recap(second, f"/api/v1/workspaces/{other}"))["changes"] == []
