"""Events and milestones: the name is the subject, details go in a built-in Description; event
types always take notes and act as context (product owner, 2026-12-25)."""

from httpx import AsyncClient

from tests.conftest import create_test_session
from tests.test_ai_conversations import (  # pyright: ignore[reportPrivateUsage]
    Scripted,
    _apply,
    _seed,
    _stage,
)
from tests.test_ai_conversations import agent as agent
from tests.test_events import _node_id  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws


async def test_built_in_types_have_a_description_and_locked_event_flags(
    client: AsyncClient,
) -> None:
    admin = await create_test_session("event-description@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    (event_type,) = [t for t in types if t["is_event"]]
    (milestone_type,) = [t for t in types if t["is_milestone"]]
    for built_in in (event_type, milestone_type):
        (description,) = [p for p in built_in["properties"] if p["key"] == "description"]
        assert description["datatype"] == "long_text"
        assert description["label"] == "Description"
    assert event_type["has_notes"] and event_type["is_context_capable"]

    for flag in ("has_notes", "is_context_capable"):
        refused = await client.patch(
            f"{root}/node-types/{event_type['id']}",
            json={flag: False},
            headers={**admin.headers, "If-Match": f'"{event_type["version"]}"'},
        )
        assert refused.status_code == 422, refused.text
        assert flag in refused.text


async def test_octopilot_fills_the_subject_and_the_description(
    client: AsyncClient, agent: Scripted
) -> None:
    root, admin = await _seed(client)
    details = "Agreed the Q1 budget; Demo PM sends the revised plan by Friday."
    draft = await _stage(
        client,
        agent,
        root,
        admin,
        "Log the budget call and the milestone",
        [
            {
                "kind": "create_event",
                "title": "Budget call",
                "date": "2026-12-03",
                "status": "confirmed",
                "involves": ["Demo PM"],
                "description": details,
            },
            {
                "kind": "create_milestone",
                "title": "Budget approved",
                "target_date": "2027-01-15",
                "description": "Q1 budget signed off by the sponsor.",
            },
        ],
    )
    nodes = [item["node"] for item in draft["items"] if item["action"] == "create_node"]
    by_name = {node["display_name"]: node for node in nodes}
    assert by_name["Budget call"]["properties"]["description"] == {
        "state": "value",
        "value": details,
    }
    assert by_name["Budget approved"]["properties"]["description"]["value"].startswith("Q1 budget")
    await _apply(client, root, admin, draft)
    event_id = await _node_id(client, root, admin, "Budget call")
    node = (await client.get(f"{root}/nodes/{event_id}", headers=admin.cookies)).json()
    stored = node["properties"]["description"]
    assert (stored["state"], stored["value"]) == ("value", details)


def test_octopilot_event_and_milestone_subjects_stay_short() -> None:
    """The subject is drawn on the graph: longer than 60 characters is refused, so Octopilot
    shortens it and moves the rest to the description (product owner, 2027-01-02)."""
    import pytest
    from pydantic import ValidationError

    from octopus.modules.ai.changes import SUBJECT_MAX, ProposeChanges

    long_title = "Row-level security rollout for all Al Ain stakeholders during Christmas"
    assert len(long_title) > SUBJECT_MAX == 60
    for action in (
        {"kind": "create_event", "title": long_title, "date": "2026-12-24"},
        {"kind": "create_milestone", "title": long_title, "target_date": "2027-01-15"},
    ):
        with pytest.raises(ValidationError, match="title"):
            ProposeChanges.model_validate({"title": "Log it", "actions": [action]})
        short = {**action, "title": "RLS for Al Ain"}
        ProposeChanges.model_validate({"title": "Log it", "actions": [short]})
