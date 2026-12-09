"""M1.3 W03: projects are ordinary configured entities, never permission boundaries.

Loads the synthetic DGE ontology (`fixtures/synthetic/dge/ontology.json`) through the normal
ontology commands, then proves that `project` is just a node type, that one person relates to
many projects through typed relationships without duplication, and that no permission, policy
row, RLS policy, column, function or constraint refers to a project (ADR-0001).
"""

from __future__ import annotations

import dataclasses
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.commands.policy import POLICY
from tests.conftest import create_test_session
from tests.dge import load_dge_ontology
from tests.helpers import Env, OwnerDB
from tests.test_workspaces import create_ws

ROLE_MATRIX = Path(__file__).parent / "fixtures" / "role_matrix.yaml"


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test")
    editor = await create_test_session("editor@synthetic.test")
    viewer = await create_test_session("viewer@synthetic.test")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


async def _node_types(env: Env) -> dict[str, dict[str, Any]]:
    r = await env.client.get(f"{env.root}/node-types", headers=env.viewer.cookies)
    assert r.status_code == 200, r.text
    return {t["key"]: t for t in r.json()}


async def test_project_is_a_configured_node_type(env: Env) -> None:
    ids = await load_dge_ontology(env.client, env.ws, env.admin)
    for key in ("person", "organization", "project", "contributes_to", "leads"):
        assert key in ids
    types = await _node_types(env)
    project, person = types["project"], types["person"]
    # Same response shape as any other configured type; nothing project-specific.
    assert set(project) == set(person)
    assert project["id"] == ids["project"]
    assert project["icon"] == "folder-kanban"
    assert [p["key"] for p in project["properties"]] == ["budget_available_until"]
    assert project["properties"][0]["datatype"] == "date"
    assert [o["key"] for o in types["organization"]["properties"][0]["options"]] == [
        "government_institution",
        "ministry",
        "consulting_company",
    ]

    # Editable by an administrator, like any type.
    r = await env.client.patch(
        f"{env.root}/node-types/{project['id']}",
        json={"label": "Engagement Project"},
        headers={**env.admin.headers, "If-Match": f'"{project["version"]}"'},
    )
    assert r.status_code == 200, r.text
    edited = r.json()
    assert edited["label"] == "Engagement Project" and edited["key"] == "project"

    # Not editable by an editor: ordinary schema-command role rules apply.
    r = await env.client.patch(
        f"{env.root}/node-types/{project['id']}",
        json={"label": "Other"},
        headers={**env.editor.headers, "If-Match": f'"{edited["version"]}"'},
    )
    assert r.status_code == 403 and r.json()["type"] == "forbidden_action"

    # Archivable, like any type.
    r = await env.client.post(
        f"{env.root}/node-types/{project['id']}/archive",
        headers={**env.admin.headers, "If-Match": f'"{edited["version"]}"'},
    )
    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is not None
    assert "project" not in await _node_types(env)


async def test_person_relates_to_two_projects_without_duplication(env: Env) -> None:
    await load_dge_ontology(env.client, env.ws, env.admin)
    person = await env.node("person", "Demo FDE A")
    education = await env.node("project", "Education Ontology")
    health = await env.node("project", "Health Ontology")

    for rel_key, target in (
        ("contributes_to", education),
        ("contributes_to", health),
        ("leads", education),
    ):
        r = await env.create(rel_key, person["id"], target["id"])
        assert r.status_code == 201, r.text

    rels = await env.node_rels(person["id"])
    assert len(rels) == 3
    rows = sorted((rel["relationship_type"]["key"], rel["other"]["display_name"]) for rel in rels)
    assert rows == [
        ("contributes_to", "Education Ontology"),
        ("contributes_to", "Health Ontology"),
        ("leads", "Education Ontology"),
    ]
    assert {rel["direction"] for rel in rels} == {"outgoing"}

    r = await env.client.get(
        f"{env.root}/nodes",
        params={"type": "person", "q": "Demo FDE A"},
        headers=env.viewer.cookies,
    )
    assert r.status_code == 200, r.text
    assert [n["id"] for n in r.json()["items"]] == [person["id"]]

    # The same person is never created twice silently: the duplicate warning fires.
    r = await env.client.post(
        f"{env.root}/nodes",
        json={"node_type_key": "person", "display_name": "Demo FDE A"},
        headers=env.editor.headers,
    )
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["type"] == "confirmation_required" and body["code"] == "possible_duplicate"
    assert body["conflicting_ids"] == [person["id"]]


def _policy_text() -> str:
    parts: list[str] = []
    for name, policy in POLICY.items():
        parts.append(name)
        parts.extend(f"{f.name}={getattr(policy, f.name)}" for f in dataclasses.fields(policy))
    return "\n".join(parts)


def _mentions_project(text: str) -> bool:
    """The W03 matcher: any case-insensitive occurrence of "project" (also inside identifiers)."""
    return "project" in text.lower()


def test_project_matcher_positive_control() -> None:
    """Proves the scan below can fail: synthetic strings it must catch, and one it must not."""
    for caught in (
        "graph.archive_project",
        "workspace_id = octopus_project_scope()",
        "CHECK (Project_ID IS NOT NULL)",
        "PROJECT",
    ):
        assert _mentions_project(caught), caught
    assert not _mentions_project("octopus_is_member(workspace_id, user_id)")


async def test_no_permission_refers_to_a_project(owner_db: OwnerDB) -> None:
    assert not _mentions_project(_policy_text())
    assert not _mentions_project(ROLE_MATRIX.read_text())

    policies = await owner_db.fetch(
        "SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies"
    )
    assert policies, "expected RLS policies to exist"
    for row in policies:
        text = " ".join(
            str(row[k] or "") for k in ("tablename", "policyname", "qual", "with_check")
        )
        assert not _mentions_project(text), row["policyname"]

    columns = await owner_db.fetch(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE table_schema = 'public'"
    )
    assert columns
    offending = [
        (c["table_name"], c["column_name"]) for c in columns if _mentions_project(c["column_name"])
    ]
    assert offending == []

    # Function names and bodies in the public schema (the RLS helpers and SECURITY DEFINER
    # functions are where an access rule could hide).
    functions = await owner_db.fetch(
        "SELECT p.proname, p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
        "WHERE n.nspname = 'public'"
    )
    assert any(f["proname"] == "octopus_is_member" for f in functions)
    offending = [f["proname"] for f in functions if _mentions_project(f["proname"] + f["prosrc"])]
    assert offending == []

    # Constraint names and definitions (CHECK, FK, UNIQUE) on public tables.
    constraints = await owner_db.fetch(
        "SELECT c.conname, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c "
        "JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public'"
    )
    assert constraints
    offending = [c["conname"] for c in constraints if _mentions_project(c["conname"] + c["def"])]
    assert offending == []
