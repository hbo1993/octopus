from __future__ import annotations

import base64
from datetime import date
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import yaml
from httpx import AsyncClient, Response

from octopus.modules.changesets.schemas import AddTask, StageIn
from octopus.modules.changesets.service import (
    ReviseTaskDraft,
    Stage,
    handle_revise_task_draft,
    handle_stage,
)
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.commands.policy import POLICY, ROLES, role_allows
from octopus.platform.errors import ForbiddenAction
from tests.conftest import SignedInUser, create_test_session
from tests.test_workspaces import create_ws, workspace_role_cells

FIXTURE = Path(__file__).parent / "fixtures" / "role_matrix.yaml"


def load_matrix() -> dict[str, dict[str, Any]]:
    data: dict[str, Any] = yaml.safe_load(FIXTURE.read_text())
    return data["commands"]


def test_policy_table_matches_role_matrix_fixture() -> None:
    matrix = load_matrix()
    assert set(POLICY) == set(matrix), "POLICY keys and role_matrix.yaml rows must match"
    for name, row in matrix.items():
        policy = POLICY[name]
        assert policy.ai_exposure == row["ai"], name
        if row["requires"] == "org_creator":
            assert policy.required_role == "org_creator", name
            assert all(row[role] == "allow" for role in ROLES), name
            continue
        assert row["requires"] == "workspace_role", name
        for role in ROLES:
            expected = row[role] == "allow"
            assert role_allows(role, policy.required_role) is expected, (name, role)


async def _setup(client: AsyncClient, role: str) -> tuple[str, SignedInUser]:
    admin = await create_test_session("admin@synthetic.test")
    actor = await create_test_session("actor@synthetic.test")
    ws = await create_ws(client, admin)
    if role != "admin":
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": actor.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
        return ws, actor
    return ws, admin


async def _relationship_type_cell(
    client: AsyncClient, command: str, root: str, admin: SignedInUser, actor: SignedInUser
) -> Any:
    base = f"{root}/relationship-types"
    r = await client.post(
        base,
        json={"label": "Fixture Rel", "forward_label": "rel", "inverse_label": "ler"},
        headers=admin.headers,
    )
    rt = r.json()
    version = rt["version"]
    if command == "ontology.restore_relationship_type":
        r = await client.post(
            f"{base}/{rt['id']}/archive", headers={**admin.headers, "If-Match": f'"{version}"'}
        )
        assert r.status_code == 200
        version = r.json()["version"]
    hdr = {**actor.headers, "If-Match": f'"{version}"'}
    if command == "ontology.update_relationship_type":
        return await client.patch(f"{base}/{rt['id']}", json={"label": "New"}, headers=hdr)
    action = "archive" if command == "ontology.archive_relationship_type" else "restore"
    return await client.post(f"{base}/{rt['id']}/{action}", headers=hdr)


async def _participant_def_cell(
    client: AsyncClient, command: str, root: str, admin: SignedInUser, actor: SignedInUser
) -> Any:
    r = await client.post(
        f"{root}/node-types",
        json={"label": "Fixture Association", "is_association": True},
        headers=admin.headers,
    )
    assoc = r.json()
    r = await client.post(
        f"{root}/relationship-types",
        json={"label": "Fixture Part", "forward_label": "part", "inverse_label": "trap"},
        headers=admin.headers,
    )
    body = {"role_key": "member", "label": "Member", "relationship_type_id": r.json()["id"]}
    url = f"{root}/node-types/{assoc['id']}/participants"
    if command == "ontology.add_participant_def":
        return await client.post(url, json=body, headers=actor.headers)
    r = await client.post(url, json=body, headers=admin.headers)
    assert r.status_code == 201, r.text
    part = r.json()
    return await client.patch(
        f"{url}/{part['id']}",
        json={"label": "Renamed"},
        headers={**actor.headers, "If-Match": f'"{part["version"]}"'},
    )


ONTOLOGY_COMMANDS = sorted(c for c in load_matrix() if c.startswith("ontology."))


def _ontology_cells() -> list[tuple[str, str, str]]:
    return [(c, r, load_matrix()[c][r]) for c in ONTOLOGY_COMMANDS for r in ROLES]


@pytest.mark.parametrize(("command", "role", "outcome"), _ontology_cells())
async def test_ontology_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    ws, actor = await _setup(client, role)
    root = f"/api/v1/workspaces/{ws}"
    base = f"{root}/node-types"
    # Fixture state is created by an admin regardless of the actor's role.
    r = await client.post(base, json={"label": "Fixture Type"}, headers=admin.headers)
    assert r.status_code == 201
    nt = r.json()
    r = await client.post(
        f"{base}/{nt['id']}/properties",
        json={"label": "Fixture Prop", "datatype": "short_text"},
        headers=admin.headers,
    )
    prop = r.json()
    if_match = {"If-Match": f'"{nt["version"]}"'}
    hdr = {**actor.headers, **if_match}

    if command == "ontology.create_node_type":
        r = await client.post(base, json={"label": "Other"}, headers=actor.headers)
    elif command == "ontology.update_node_type":
        r = await client.patch(f"{base}/{nt['id']}", json={"label": "New"}, headers=hdr)
    elif command == "ontology.archive_node_type":
        r = await client.post(f"{base}/{nt['id']}/archive", headers=hdr)
    elif command == "ontology.restore_node_type":
        # Restore needs an archived type: archive it first as an admin.
        r = await client.post(f"{base}/{nt['id']}/archive", headers={**admin.headers, **if_match})
        assert r.status_code == 200
        hdr = {**actor.headers, "If-Match": f'"{r.json()["version"]}"'}
        r = await client.post(f"{base}/{nt['id']}/restore", headers=hdr)
    elif command == "ontology.create_relationship_type":
        r = await client.post(
            f"{root}/relationship-types",
            json={"label": "Rel", "forward_label": "rel", "inverse_label": "ler"},
            headers=actor.headers,
        )
    elif command.endswith("_relationship_type"):
        r = await _relationship_type_cell(client, command, root, admin, actor)
    elif command.endswith("_participant_def"):
        r = await _participant_def_cell(client, command, root, admin, actor)
    elif command == "ontology.add_property_def":
        r = await client.post(
            f"{base}/{nt['id']}/properties",
            json={"label": "Another", "datatype": "boolean"},
            headers=actor.headers,
        )
    elif command == "ontology.delete_property_def":
        url = f"{base}/{nt['id']}/properties/{prop['id']}"
        impact = (await client.get(f"{url}/impact", headers=actor.cookies)).json()
        r = await client.post(
            f"{url}/delete",
            json={"confirm_fingerprint": impact["fingerprint"]},
            headers={**actor.headers, "If-Match": f'"{prop["version"]}"'},
        )
    elif command == "ontology.reorder_property_defs":
        r = await client.put(
            f"{base}/{nt['id']}/property-order",
            json={"property_ids": [prop["id"]], "expected_version": nt["version"]},
            headers=actor.headers,
        )
    else:
        assert command == "ontology.update_property_def"
        r = await client.patch(
            f"{base}/{nt['id']}/properties/{prop['id']}",
            json={"label": "Renamed"},
            headers={**actor.headers, "If-Match": f'"{prop["version"]}"'},
        )

    if outcome == "allow":
        assert r.status_code in (200, 201), r.text
    else:
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"


async def _relationship_cell(
    client: AsyncClient,
    command: str,
    root: str,
    node_type_key: str,
    node_id: str,
    admin: SignedInUser,
    actor: SignedInUser,
) -> Any:
    r = await client.post(
        f"{root}/relationship-types",
        json={"label": "Fixture Rel", "forward_label": "rel", "inverse_label": "ler"},
        headers=admin.headers,
    )
    rel_type = r.json()
    r = await client.post(
        f"{root}/nodes",
        json={"node_type_key": node_type_key, "display_name": "Fixture Two"},
        headers=admin.headers,
    )
    other = r.json()
    body = {
        "relationship_type_key": rel_type["key"],
        "source_id": node_id,
        "target_id": other["id"],
    }
    if command == "graph.create_relationship":
        return await client.post(f"{root}/relationships", json=body, headers=actor.headers)
    r = await client.post(f"{root}/relationships", json=body, headers=admin.headers)
    rel = r.json()
    if command == "graph.restore_relationship":
        r = await client.post(
            f"{root}/relationships/{rel['id']}/archive",
            headers={**admin.headers, "If-Match": '"1"'},
        )
        assert r.status_code == 200, r.text
        rel = r.json()
    if command == "graph.end_relationship":
        return await client.post(
            f"{root}/relationships/{rel['id']}/end",
            json={"valid_to": {"date": "2026-06-30", "precision": "day"}},
            headers={**actor.headers, "If-Match": f'"{rel["version"]}"'},
        )
    if command == "graph.update_relationship":
        return await client.patch(
            f"{root}/relationships/{rel['id']}",
            json={"validity": {"from": {"status": "unknown"}, "to": {"status": "unknown"}}},
            headers={**actor.headers, "If-Match": f'"{rel["version"]}"'},
        )
    if command == "graph.add_relationship_note":
        return await client.post(
            f"{root}/relationships/{rel['id']}/notes",
            json={"body": "Fixture"},
            headers=actor.headers,
        )
    if command == "graph.archive_relationship_note":
        r = await client.post(
            f"{root}/relationships/{rel['id']}/notes",
            json={"body": "Fixture"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
        note = r.json()
        return await client.post(
            f"{root}/relationship-notes/{note['id']}/archive",
            json={"expected_version": note["version"]},
            headers=actor.headers,
        )
    if command == "graph.delete_relationship":
        return await client.post(
            f"{root}/relationships/{rel['id']}/delete",
            json={"confirm": True},
            headers={**actor.headers, "If-Match": f'"{rel["version"]}"'},
        )
    action = "archive" if command == "graph.archive_relationship" else "restore"
    return await client.post(
        f"{root}/relationships/{rel['id']}/{action}",
        headers={**actor.headers, "If-Match": f'"{rel["version"]}"'},
    )


GRAPH_COMMANDS = sorted(c for c in load_matrix() if c.startswith("graph."))


async def _opportunity_cell(
    client: AsyncClient,
    command: str,
    root: str,
    node_id: str,
    admin: SignedInUser,
    actor: SignedInUser,
) -> Response:
    url = f"{root}/opportunities"
    body = {"display_name": "Fixture Opportunity"}
    if command == "graph.create_opportunity":
        return await client.post(url, json=body, headers=actor.headers)
    created = await client.post(url, json=body, headers=admin.headers)
    assert created.status_code == 201, created.text
    opportunity = created.json()
    detail = f"{url}/{opportunity['id']}"
    if command == "graph.set_medpicc_tags":
        return await client.patch(
            f"{detail}/medpicc/{node_id}",
            json={"tags": ["champion"], "expected_version": 0},
            headers=actor.headers,
        )
    assert command == "graph.update_opportunity"
    return await client.patch(
        detail,
        json={
            "display_name": "Renamed Fixture Opportunity",
            "expected_version": opportunity["version"],
            "expected_node_version": opportunity["node_version"],
            "previous_champion": [],
            "previous_economic_buyer": [],
        },
        headers=actor.headers,
    )


async def _company(client: AsyncClient, root: str, admin: SignedInUser) -> str:
    categories = (await client.get(f"{root}/group-categories", headers=admin.cookies)).json()
    return str(next(c["id"] for c in categories if c["name"] == "Company"))


async def _resolve_cell(
    client: AsyncClient,
    command: str,
    root: str,
    type_key: str,
    node: dict[str, Any],
    admin: SignedInUser,
    actor: SignedInUser,
) -> Response:
    """resolve_task answers a general task; merge_nodes runs through "same" on a same_records
    task (it has no route of its own)."""
    if command == "graph.resolve_task":
        created = await client.post(
            f"{root}/tasks", json={"title": "Fixture task"}, headers=admin.headers
        )
        assert created.status_code == 201, created.text
        task = created.json()
        answer, extra = "done", {}
    else:
        r = await client.post(
            f"{root}/nodes",
            json={"node_type_key": type_key, "display_name": "Fixture copy"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
        copy = r.json()
        item = {
            "id": str(uuid4()),
            "action": "create_task",
            "title": "Fixture same",
            "kind": "same_records",
            "related": {"kind": "node", "id": copy["id"], "version": copy["version"]},
            "other": {"kind": "node", "id": node["id"], "version": node["version"]},
        }
        draft = (
            await client.post(
                f"{root}/change-sets",
                json={"title": "Fixture", "items": [item]},
                headers=admin.headers,
            )
        ).json()
        applied = await client.post(
            f"{root}/change-sets/{draft['id']}/apply",
            json={"fingerprint": draft["fingerprint"], "approve": [item["id"]]},
            headers=admin.headers,
        )
        assert applied.status_code == 200, applied.text
        tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
        task = next(t for t in tasks if t["title"] == "Fixture same")
        answer = "same"
        extra = {"related_version": copy["version"], "other_version": node["version"]}
    return await client.post(
        f"{root}/tasks/{task['id']}/resolve",
        json={"answer": answer, **extra},
        headers={**actor.headers, "If-Match": f'"{task["version"]}"'},
    )


def _graph_cells() -> list[tuple[str, str, str]]:
    return [(c, r, load_matrix()[c][r]) for c in GRAPH_COMMANDS for r in ROLES]


@pytest.mark.parametrize(("command", "role", "outcome"), _graph_cells())
async def test_graph_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    ws, actor = await _setup(client, role)
    root = f"/api/v1/workspaces/{ws}"
    r = await client.post(
        f"{root}/node-types",
        json={"label": "Fixture Type", "has_notes": True},
        headers=admin.headers,
    )
    nt = r.json()
    r = await client.post(
        f"{root}/nodes",
        json={"node_type_key": nt["key"], "display_name": "Fixture"},
        headers=admin.headers,
    )
    node = r.json()
    if_match = {"If-Match": '"1"'}
    if command.endswith("_relationship") or command.endswith("_relationship_note"):
        r = await _relationship_cell(client, command, root, nt["key"], node["id"], admin, actor)
    elif command.endswith("_opportunity") or command == "graph.set_medpicc_tags":
        r = await _opportunity_cell(client, command, root, node["id"], admin, actor)
    elif command == "graph.create_task":
        r = await client.post(
            f"{root}/tasks", json={"title": "Fixture task"}, headers=actor.headers
        )
    elif command == "graph.update_task":
        created = await client.post(
            f"{root}/tasks", json={"title": "Fixture task"}, headers=admin.headers
        )
        assert created.status_code == 201, created.text
        task = created.json()
        r = await client.patch(
            f"{root}/tasks/{task['id']}",
            json={"title": task["title"], "status": "done", "expected_version": task["version"]},
            headers=actor.headers,
        )
    elif command in ("graph.resolve_task", "graph.merge_nodes"):
        r = await _resolve_cell(client, command, root, nt["key"], node, admin, actor)
    elif command == "graph.add_note":
        r = await client.post(
            f"{root}/nodes/{node['id']}/notes", json={"body": "Fixture"}, headers=actor.headers
        )
    elif command in ("graph.update_note", "graph.archive_note"):
        created = await client.post(
            f"{root}/nodes/{node['id']}/notes", json={"body": "Fixture"}, headers=admin.headers
        )
        assert created.status_code == 201, created.text
        note = created.json()
        if command == "graph.update_note":
            r = await client.patch(
                f"{root}/notes/{note['id']}",
                json={"body": "Changed", "expected_version": note["version"]},
                headers=actor.headers,
            )
        else:
            r = await client.post(
                f"{root}/notes/{note['id']}/archive",
                json={"expected_version": note["version"]},
                headers=actor.headers,
            )
    elif command == "graph.update_claim":
        r = await client.patch(
            f"{root}/claims/node/{node['id']}",
            json={"verification": "verified"},
            headers={**actor.headers, **if_match},
        )
    elif command == "graph.reconfirm_claim":
        r = await client.post(
            f"{root}/claims/node/{node['id']}/reconfirm", headers={**actor.headers, **if_match}
        )
    elif command == "graph.attach_evidence":
        r = await client.post(
            f"{root}/evidence",
            json={
                "target": {"kind": "node", "id": node["id"]},
                "source_type": "note",
                "title": "Synthetic note",
            },
            headers=actor.headers,
        )
    elif command == "graph.update_group":
        group = await client.post(
            f"{root}/groups",
            json={"name": "Fixture Group", "category_id": await _company(client, root, admin)},
            headers=admin.headers,
        )
        assert group.status_code == 201, group.text
        r = await client.patch(
            f"{root}/groups/{group.json()['id']}",
            json={"name": "Renamed Fixture Group"},
            headers={**actor.headers, **if_match},
        )
    elif command == "graph.create_group":
        r = await client.post(
            f"{root}/groups",
            json={"name": "Fixture Group", "category_id": await _company(client, root, admin)},
            headers=actor.headers,
        )
    elif command == "graph.create_group_category":
        r = await client.post(
            f"{root}/group-categories",
            json={"name": "Fixture Category", "node_type_ids": [nt["id"]]},
            headers=actor.headers,
        )
    elif command == "graph.update_group_category":
        r = await client.patch(
            f"{root}/group-categories/{await _company(client, root, admin)}",
            json={"node_type_ids": [nt["id"]]},
            headers={**actor.headers, **if_match},
        )
    elif command == "graph.create_event_channel":
        r = await client.post(
            f"{root}/event-channels",
            json={"name": "Fixture channel", "icon_key": "phone"},
            headers=actor.headers,
        )
    elif command == "graph.update_event_channel":
        channels = (await client.get(f"{root}/event-channels", headers=admin.cookies)).json()
        r = await client.patch(
            f"{root}/event-channels/{channels[0]['id']}",
            json={"name": "Renamed channel"},
            headers={**actor.headers, **if_match},
        )
    elif command == "graph.reorder_event_channels":
        channels = (await client.get(f"{root}/event-channels", headers=admin.cookies)).json()
        r = await client.put(
            f"{root}/event-channel-order",
            json={"channel_ids": [c["id"] for c in reversed(channels)]},
            headers=actor.headers,
        )
    elif command == "graph.create_node":
        r = await client.post(
            f"{root}/nodes",
            json={"node_type_key": nt["key"], "display_name": "Other"},
            headers=actor.headers,
        )
    elif command == "graph.update_node":
        r = await client.patch(
            f"{root}/nodes/{node['id']}",
            json={"display_name": "Renamed"},
            headers={**actor.headers, **if_match},
        )
    elif command == "graph.archive_node":
        r = await client.post(
            f"{root}/nodes/{node['id']}/archive", headers={**actor.headers, **if_match}
        )
    elif command == "graph.delete_node":
        # The preview is taken by the admin; the actor confirms with its fingerprint.
        r = await client.get(f"{root}/nodes/{node['id']}/impact", headers=admin.cookies)
        assert r.status_code == 200, r.text
        r = await client.post(
            f"{root}/nodes/{node['id']}/delete",
            json={"confirm_fingerprint": r.json()["fingerprint"]},
            headers={**actor.headers, **if_match},
        )
    else:
        assert command == "graph.restore_node"
        r = await client.post(
            f"{root}/nodes/{node['id']}/archive", headers={**admin.headers, **if_match}
        )
        assert r.status_code == 200
        r = await client.post(
            f"{root}/nodes/{node['id']}/restore",
            headers={**actor.headers, "If-Match": '"2"'},
        )
    if outcome == "allow":
        assert r.status_code in (200, 201), r.text
    else:
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"


def _client_cells() -> list[tuple[str, str, str]]:
    return [
        (command, role, row[role])
        for command, row in load_matrix().items()
        if command.startswith("client.")
        for role in ROLES
    ]


@pytest.mark.parametrize(("command", "role", "outcome"), _client_cells())
async def test_client_entry_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    ws, actor = await _setup(client, role)
    url = f"/api/v1/workspaces/{ws}/client-entries"
    body = {"title": "Fixture", "body": "Fixture"}
    if command == "client.add_entry":
        r = await client.post(url, json=body, headers=actor.headers)
    else:
        created = await client.post(url, json=body, headers=admin.headers)
        assert created.status_code == 201, created.text
        entry = created.json()
        if command == "client.update_entry":
            r = await client.patch(
                f"{url}/{entry['id']}",
                json={"body": "Changed", "expected_version": entry["version"]},
                headers=actor.headers,
            )
        else:
            assert command == "client.archive_entry"
            r = await client.post(
                f"{url}/{entry['id']}/archive",
                json={"expected_version": entry["version"]},
                headers=actor.headers,
            )
    if outcome == "allow":
        assert r.status_code in (200, 201), r.text
    else:
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"


def _change_set_cells() -> list[tuple[str, str, str]]:
    return [
        (command, role, row[role])
        for command, row in load_matrix().items()
        if command.startswith("change_set.")
        for role in ROLES
    ]


@pytest.mark.parametrize(("command", "role", "outcome"), _change_set_cells())
async def test_change_set_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    admin = await create_test_session("admin@synthetic.test")
    ws, actor = await _setup(client, role)
    root = f"/api/v1/workspaces/{ws}"
    if command == "change_set.revise_task_draft":
        # The command has no HTTP surface; exercise it the way the AI runtime would.
        def ai(user: SignedInUser) -> WorkspaceContext:
            return WorkspaceContext(
                workspace_id=UUID(ws), user_id=user.user_id, request_id="r-ai", origin="ai"
            )

        item_id = uuid4()
        staged = await dispatch(
            ai(actor if outcome == "allow" else admin),
            Stage(
                body=StageIn(
                    title="Fixture Task",
                    items=[AddTask(id=item_id, action="create_task", title="Fixture Task")],
                ),
                source="ai_command",
                proposal_id=uuid4(),
            ),
            handle_stage,
        )
        revise = ReviseTaskDraft(
            id=staged.value.id,
            fingerprint=staged.value.fingerprint,
            task_item_id=item_id,
            due_on=date(2027, 1, 15),
        )
        if outcome == "allow":
            revised = await dispatch(ai(actor), revise, handle_revise_task_draft)
            assert revised.value.items[0].due_on == date(2027, 1, 15)
        else:
            with pytest.raises(ForbiddenAction):
                await dispatch(ai(actor), revise, handle_revise_task_draft)
        return
    node_type = await client.post(
        f"{root}/node-types", json={"label": "Fixture Type"}, headers=admin.headers
    )
    assert node_type.status_code == 201, node_type.text
    node = {"node_type_key": node_type.json()["key"], "display_name": "Fixture Node"}
    item = {
        "id": str(uuid4()),
        "action": "create_node",
        "node": node,
    }
    url = f"{root}/change-sets"
    proposal = {"title": "Fixture Change Set", "items": [item]}
    if command == "change_set.stage":
        response = await client.post(url, json=proposal, headers=actor.headers)
    else:
        staged = await client.post(url, json=proposal, headers=admin.headers)
        assert staged.status_code == 201, staged.text
        draft = staged.json()
        detail = f"{url}/{draft['id']}"
        approval = {"fingerprint": draft["fingerprint"], "approve": [item["id"]]}
        if command == "change_set.edit":
            edited_item = {**item, "node": {**node, "display_name": "Renamed Fixture Node"}}
            response = await client.patch(
                detail,
                json={"fingerprint": draft["fingerprint"], "items": [edited_item]},
                headers=actor.headers,
            )
        elif command == "change_set.apply":
            response = await client.post(f"{detail}/apply", json=approval, headers=actor.headers)
        else:
            assert command == "change_set.undo"
            applied = await client.post(f"{detail}/apply", json=approval, headers=admin.headers)
            assert applied.status_code == 200, applied.text
            response = await client.post(
                f"{detail}/undo",
                json={"fingerprint": applied.json()["undo_fingerprint"]},
                headers=actor.headers,
            )
    if outcome == "allow":
        expected_status = 201 if command == "change_set.stage" else 200
        assert response.status_code == expected_status, response.text
    else:
        assert response.status_code == 403, response.text
        assert response.json()["type"] == "forbidden_action"


def _bootstrap_cells() -> list[tuple[str, str, str]]:
    return [
        (command, role, row[role])
        for command, row in load_matrix().items()
        if command.startswith("bootstrap.")
        for role in ROLES
    ]


@pytest.mark.parametrize(("command", "role", "outcome"), _bootstrap_cells())
async def test_bootstrap_role_matrix_api_cells(
    client: AsyncClient, command: str, role: str, outcome: str
) -> None:
    assert command == "bootstrap.apply_schema"
    _, actor = await _setup(client, role)
    ws = (await client.get("/api/v1/workspaces", headers=actor.cookies)).json()[0]["id"]
    root = f"/api/v1/workspaces/{ws}"
    started = await client.post(
        f"{root}/bootstrap",
        headers=actor.headers,
        json={
            "request_id": str(uuid4()),
            "filename": "matrix.csv",
            "content_base64": base64.b64encode(b"Name,Team\nRiley,Data\nSam,Data\n").decode(),
        },
    )
    if role == "viewer":
        assert started.status_code == 403, started.text  # a viewer cannot reach the schema step
        assert started.json()["type"] == "forbidden_action"
        return
    assert started.status_code == 200, started.text
    run = started.json()
    applied = await client.post(
        f"{root}/bootstrap/{run['id']}/schema",
        headers=actor.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    if outcome == "allow":
        assert applied.status_code == 200, applied.text
    else:
        assert applied.status_code == 403, applied.text
        assert applied.json()["type"] == "forbidden_action"


def test_every_matrix_command_has_an_http_cell_test() -> None:
    cells = (
        _ontology_cells()
        + workspace_role_cells()
        + _graph_cells()
        + _change_set_cells()
        + _client_cells()
        + _bootstrap_cells()
    )
    covered = {command for command, _, _ in cells}
    assert covered == set(load_matrix()), "add an HTTP cell test for every new matrix command"
