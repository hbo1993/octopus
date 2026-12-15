"""The replay recap summarises one day of recorded graph steps (chat no longer routes here)."""

from datetime import UTC, datetime, timedelta, tzinfo

import pytest

from octopus.modules.ai import timeline
from tests.conftest import create_test_session
from tests.helpers import Env
from tests.test_relationships import env as env
from tests.test_workspaces import create_ws


async def test_timeline_recap_replays_same_day_reversals(env: Env) -> None:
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

    recap_path = f"{env.root}/ai/timeline/recap"
    recap = await env.client.get(recap_path, headers=env.viewer.cookies, params={"day": str(today)})
    assert recap.status_code == 200, recap.text
    assert recap.headers["cache-control"] == "no-store"
    answer = recap.json()
    assert answer["kind"] == "timeline"
    assert "disappeared and later reappeared" in answer["message"]
    changes = [change for change in answer["changes"] if change["id"] == edge["id"]]
    assert [change["action"] for change in changes] == ["added", "removed", "added"]
    assert changes[0]["at"] == edge["created_at"]
    removed = changes[1]
    assert datetime.fromisoformat(removed["view_at"]) < datetime.fromisoformat(removed["at"])
    history = await env.client.get(f"{env.root}/ai/chat/history", headers=env.viewer.cookies)
    assert history.json()["turns"] == []
    stranger = await create_test_session("timeline-stranger@synthetic.test")
    denied = await env.client.get(recap_path, headers=stranger.cookies, params={"day": str(today)})
    assert denied.status_code == 404
    other = await create_ws(env.client, env.admin)
    other_recap = await env.client.get(
        f"/api/v1/workspaces/{other}/ai/timeline/recap",
        headers=env.admin.cookies,
        params={"day": str(today)},
    )
    assert other_recap.status_code == 200
    assert other_recap.json()["changes"] == []


async def test_timeline_recap_bounds_the_day_by_the_database_clock(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Recorded steps carry database time, so an API clock behind it must not hide them."""
    person = await env.node_type("Person")
    source = await env.node(person["key"], "Clock Source")
    target = await env.node(person["key"], "Clock Target")
    relation = await env.create((await env.rel_type())["key"], source["id"], target["id"])
    assert relation.status_code == 201, relation.text
    archived = await env.act(relation.json(), "archive")
    restored = await env.act(archived.json(), "restore")
    assert restored.status_code == 200, restored.text

    class _ApiClockBehind(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> "_ApiClockBehind":
            moment = datetime.now(tz) - timedelta(seconds=5)
            return cls.fromtimestamp(moment.timestamp(), moment.tzinfo)

    monkeypatch.setattr(timeline, "datetime", _ApiClockBehind)
    recap = await env.client.get(
        f"{env.root}/ai/timeline/recap",
        headers=env.viewer.cookies,
        params={"day": str(datetime.now(UTC).date())},
    )
    assert recap.status_code == 200, recap.text
    assert "disappeared and later reappeared" in recap.json()["message"]
    actions = [c["action"] for c in recap.json()["changes"] if c["id"] == relation.json()["id"]]
    assert actions == ["added", "removed", "added"]
