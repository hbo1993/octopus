"""Replay reconstructs the canvas at recorded times and respects explicit start dates."""

from datetime import datetime, timedelta
from typing import Any

from tests.helpers import Env, OwnerDB
from tests.test_relationships import env as env


def _before(at: str) -> str:
    return (datetime.fromisoformat(at) - timedelta(microseconds=1)).isoformat()


async def test_replays_node_and_relationship_changes(env: Env) -> None:
    nt = await env.node_type("Person")
    a = await env.node(nt["key"], "Ada")
    b = await env.node(nt["key"], "Bo")
    rt = await env.rel_type()
    relation = await env.create(rt["key"], a["id"], b["id"])
    assert relation.status_code == 201, relation.text
    relationship = relation.json()

    headers = {**env.editor.headers, "If-Match": f'"{a["version"]}"'}
    rename = await env.client.patch(
        f"{env.root}/nodes/{a['id']}", headers=headers, json={"display_name": "Ada Revised"}
    )
    assert rename.status_code == 200, rename.text
    archived = await env.act(relationship, "archive")
    assert archived.status_code == 200, archived.text
    restored = await env.act(archived.json(), "restore")
    assert restored.status_code == 200, restored.text

    async def snapshot(at: str) -> dict[str, Any]:
        result = await env.client.get(
            f"{env.root}/graph/replay/snapshot", params={"at": at}, headers=env.viewer.cookies
        )
        assert result.status_code == 200, result.text
        return result.json()

    assert (await snapshot(_before(a["created_at"])))["nodes"] == []
    assert (await snapshot(_before(relationship["created_at"])))["edges"] == []
    initial = await snapshot(relationship["created_at"])
    assert {n["display_name"] for n in initial["nodes"]} == {"Ada", "Bo"}
    assert [e["id"] for e in initial["edges"]] == [relationship["id"]]
    assert {n["display_name"] for n in (await snapshot(rename.json()["updated_at"]))["nodes"]} == {
        "Ada Revised",
        "Bo",
    }
    assert (await snapshot(archived.json()["updated_at"]))["edges"] == []
    assert len((await snapshot(restored.json()["updated_at"]))["edges"]) == 1
    timeline = await env.client.get(f"{env.root}/graph/replay/timeline", headers=env.viewer.cookies)
    assert timeline.status_code == 200, timeline.text
    assert {step["at"] for step in timeline.json()["steps"]} >= {
        a["created_at"],
        b["created_at"],
        relationship["created_at"],
        rename.json()["updated_at"],
        archived.json()["updated_at"],
        restored.json()["updated_at"],
    }


async def test_explicit_dates_override_creation_time_for_replay(env: Env) -> None:
    nt = await env.node_type("Person")
    rt = await env.rel_type()
    people = []
    for name in ("Ada", "Bo"):
        result = await env.client.post(
            f"{env.root}/nodes",
            headers=env.editor.headers,
            json={"node_type_key": nt["key"], "display_name": name, "starts_on": "2020-01-01"},
        )
        assert result.status_code == 201, result.text
        people.append(result.json())
    a, b = people
    result = await env.client.post(
        f"{env.root}/relationships",
        headers=env.editor.headers,
        json={
            "relationship_type_key": rt["key"],
            "source_id": a["id"],
            "target_id": b["id"],
            "validity": {
                "from": {"date": "2020-01-02", "precision": "day"},
                "to": {"date": "2020-01-03", "precision": "day"},
            },
        },
    )
    assert result.status_code == 201, result.text

    for at, expected in (
        ("2019-12-31T23:59:59Z", (0, 0)),
        ("2020-01-01T00:00:00Z", (2, 0)),
        ("2020-01-02T00:00:00Z", (2, 1)),
        ("2020-01-03T23:59:59Z", (2, 1)),
        ("2020-01-04T00:00:00Z", (2, 0)),
    ):
        view = await env.client.get(
            f"{env.root}/graph/replay/snapshot", params={"at": at}, headers=env.viewer.cookies
        )
        assert view.status_code == 200, view.text
        assert (len(view.json()["nodes"]), len(view.json()["edges"])) == expected, (at, view.json())

    timeline = await env.client.get(f"{env.root}/graph/replay/timeline", headers=env.viewer.cookies)
    assert timeline.status_code == 200, timeline.text
    days = {step["day"]: step for step in timeline.json()["steps"]}
    assert days["2020-01-01"]["daily_nodes"] == 2
    assert days["2020-01-01"]["daily_relationships"] == 0
    assert days["2020-01-02"]["daily_relationships"] == 1
    assert days["2020-01-04"]["daily_relationships"] == 1


async def test_replays_medpicc_changes(env: Env, owner_db: OwnerDB) -> None:
    person = await env.node_type("Person")
    member = await env.node(person["key"], "Ada")
    response = await env.client.post(
        f"{env.root}/opportunities",
        headers=env.editor.headers,
        json={
            "display_name": "Renewal",
            "champion": [member["id"]],
            "notes": {"identify_pain": "Manual review"},
        },
    )
    assert response.status_code == 201, response.text
    opportunity = response.json()
    node_url = f"{env.root}/nodes/{opportunity['id']}"
    node = (await env.client.get(node_url, headers=env.editor.cookies)).json()
    changed = await env.client.patch(
        f"{env.root}/opportunities/{opportunity['id']}",
        headers=env.editor.headers,
        json={
            "display_name": "Renewal",
            "notes": {"identify_pain": "Queue delays"},
            "champion": [],
            "previous_champion": [member["id"]],
            "expected_version": opportunity["version"],
            "expected_node_version": opportunity["node_version"],
            "previous_economic_buyer": [],
        },
    )
    assert changed.status_code == 200, changed.text

    async def snapshot(at: str) -> dict[str, Any]:
        result = await env.client.get(
            f"{env.root}/graph/replay/snapshot", headers=env.viewer.cookies, params={"at": at}
        )
        assert result.status_code == 200, result.text
        return result.json()

    initial = await snapshot(node["created_at"])
    assert [edge["stakeholder_role"] for edge in initial["edges"]] == ["champion"]
    assert initial["attributes"][opportunity["id"]]["identify_pain"] == "Manual review"
    # Revisions are stamped by the database clock, which may run ahead of this process's clock.
    [clock] = await owner_db.fetch("SELECT clock_timestamp() AS now")
    latest = await snapshot(clock["now"].isoformat())
    assert latest["edges"] == []
    assert latest["attributes"][opportunity["id"]]["identify_pain"] == "Queue delays"
