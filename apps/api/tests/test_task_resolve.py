"""Actionable tasks: kinds set by their creators, the resolve endpoint and graph.merge_nodes."""

from __future__ import annotations

import importlib.util
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws

MIGRATION = Path(__file__).resolve().parents[1] / "migrations/versions/0043_task_kinds.py"
SECRET_VALUE = "synthetic-linkedin-handle"


@dataclass
class Env:
    client: AsyncClient
    root: str
    ws: uuid.UUID
    admin: SignedInUser
    person: dict[str, Any]
    linkedin: str
    title: str
    rel_key: str

    async def post(self, path: str, body: dict[str, Any], user: SignedInUser | None = None) -> Any:
        r = await self.client.post(
            f"{self.root}{path}", json=body, headers=(user or self.admin).headers
        )
        assert r.status_code in (200, 201), r.text
        return r.json()

    async def node(self, name: str, **extra: Any) -> dict[str, Any]:
        body = {
            "node_type_key": self.person["key"],
            "display_name": name,
            "mode": "draft",
            "acknowledge_duplicates": True,
            **extra,
        }
        return await self.post("/nodes", body)

    async def get_node(self, node_id: str) -> dict[str, Any]:
        r = await self.client.get(f"{self.root}/nodes/{node_id}", headers=self.admin.cookies)
        assert r.status_code == 200, r.text
        return r.json()

    async def task(self, **item: Any) -> dict[str, Any]:
        """A task created the way the import creates it: an applied AddTask item."""
        title = item.pop("title", f"Synthetic task {uuid.uuid4().hex[:6]}")
        body = {
            "title": "Synthetic tasks",
            "items": [{"id": str(uuid.uuid4()), "action": "create_task", "title": title, **item}],
        }
        draft = await self.post("/change-sets", body)
        await self.post(
            f"/change-sets/{draft['id']}/apply",
            {"fingerprint": draft["fingerprint"], "approve": [body["items"][0]["id"]]},
        )
        tasks = (await self.client.get(f"{self.root}/tasks", headers=self.admin.cookies)).json()
        return next(t for t in tasks if t["title"] == title)

    async def resolve(
        self, task: dict[str, Any], answer: str, user: SignedInUser | None = None, **extra: Any
    ) -> Any:
        return await self.client.post(
            f"{self.root}/tasks/{task['id']}/resolve",
            json={"answer": answer, **extra},
            headers={**(user or self.admin).headers, "If-Match": f'"{task["version"]}"'},
        )


def ref(node: dict[str, Any]) -> dict[str, Any]:
    return {"kind": "node", "id": node["id"], "version": node["version"]}


async def _env(client: AsyncClient) -> Env:
    admin = await create_test_session("tasks-admin@synthetic.test")
    ws = await create_ws(client, admin)
    root = f"/api/v1/workspaces/{ws}"
    r = await client.post(
        f"{root}/node-types",
        json={"label": "Person", "has_power_interest": True},
        headers=admin.headers,
    )
    person = r.json()
    keys: list[str] = []
    for label, required in (("LinkedIn", True), ("Job title", False)):
        r = await client.post(
            f"{root}/node-types/{person['id']}/properties",
            json={"label": label, "datatype": "short_text", "required_for_complete": required},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
        keys.append(r.json()["key"])
    r = await client.post(
        f"{root}/relationship-types",
        json={"label": "Works with", "forward_label": "works with", "inverse_label": "worked by"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    return Env(client, root, uuid.UUID(ws), admin, person, keys[0], keys[1], r.json()["key"])


async def _member(env: Env, role: str) -> SignedInUser:
    user = await create_test_session(f"tasks-{role}@synthetic.test")
    r = await env.client.post(
        f"{env.root}/members",
        json={"email": user.email, "role": role, "reason": "Synthetic setup"},
        headers=env.admin.headers,
    )
    assert r.status_code == 201, r.text
    return user


def _value(value: str) -> dict[str, Any]:
    return {"state": "value", "value": value}


async def test_kinds_are_set_by_creators_and_not_by_the_api_body(client: AsyncClient) -> None:
    env = await _env(client)
    plain = await env.post("/tasks", {"title": "Call back"})
    assert plain["kind"] == "general" and plain["other_node_id"] is None
    assert plain["missing_keys"] == []
    forged = await client.post(
        f"{env.root}/tasks",
        json={"title": "Forged", "kind": "same_records", "missing_keys": ["x"]},
        headers=env.admin.headers,
    )
    assert forged.status_code == 422  # the public body has no kind fields

    event_type = next(
        t
        for t in (await client.get(f"{env.root}/node-types", headers=env.admin.cookies)).json()
        if t["is_event"]
    )
    event = await env.post(
        "/nodes",
        {"node_type_key": event_type["key"], "display_name": "Kick-off", "starts_on": "2027-01-04"},
    )
    tasks = (await client.get(f"{env.root}/tasks", headers=env.admin.cookies)).json()
    assert next(t for t in tasks if t["event_id"] == event["id"])["kind"] == "confirm_event"

    a, b = await env.node("Alice Martin"), await env.node("A. Martin")
    same = await env.task(kind="same_records", related=ref(b), other=ref(a))
    assert (same["kind"], same["related_node_id"], same["other_node_id"]) == (
        "same_records",
        b["id"],
        a["id"],
    )
    assert same["other_node_name"] == "Alice Martin"
    missing = await env.task(kind="missing_fields", related=ref(a), missing_keys=[env.linkedin])
    assert missing["kind"] == "missing_fields" and missing["missing_keys"] == [env.linkedin]

    # Kinds are validated: two records needed, keys of the record's type only.
    bad = {
        "title": "Bad",
        "items": [
            {
                "id": str(uuid.uuid4()),
                "action": "create_task",
                "title": "Bad",
                "kind": "missing_fields",
                "related": ref(a),
                "missing_keys": ["not_a_property"],
            }
        ],
    }
    draft = await env.post("/change-sets", bad)
    applied = await client.post(
        f"{env.root}/change-sets/{draft['id']}/apply",
        json={"fingerprint": draft["fingerprint"], "approve": [bad["items"][0]["id"]]},
        headers=env.admin.headers,
    )
    assert applied.status_code == 422, applied.text


async def test_resolve_done_and_different_and_refusals(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    a, b = await env.node("Alice Martin"), await env.node("A. Martin")
    general = await env.post("/tasks", {"title": "Call back"})

    # Wrong answer for the kind, viewer, foreign workspace, stale version, missing If-Match.
    assert (await env.resolve(general, "same")).json()["code"] == "answer_not_allowed"
    assert (await env.resolve(general, "different")).status_code == 422
    viewer = await _member(env, "viewer")
    assert (await env.resolve(general, "done", viewer)).status_code == 403
    outsider = await create_test_session("tasks-outsider@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, outsider)}"
    foreign = await client.post(
        f"{other_root}/tasks/{general['id']}/resolve",
        json={"answer": "done"},
        headers={**outsider.headers, "If-Match": '"1"'},
    )
    assert foreign.status_code == 404
    stale = await env.resolve({**general, "version": general["version"] + 1}, "done")
    assert stale.status_code == 409

    editor = await _member(env, "editor")
    done = await env.resolve(general, "done", editor)
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "done" and done.json()["version"] == general["version"] + 1
    assert (await env.resolve(done.json(), "done")).json()["code"] == "task_closed"

    same = await env.task(kind="same_records", related=ref(b), other=ref(a))
    different = await env.resolve(same, "different")
    assert different.status_code == 200 and different.json()["status"] == "done"
    for node in (a, b):  # nothing merged
        assert (await env.get_node(node["id"]))["lifecycle"] == "active"

    # missing_fields: done is refused until every listed property has an answer.
    missing = await env.task(kind="missing_fields", related=ref(a), missing_keys=[env.linkedin])
    refused = await env.resolve(missing, "done")
    assert refused.status_code == 422
    assert refused.json()["code"] == "fields_still_missing"
    assert refused.json()["labels"] == ["LinkedIn"]
    patched = await client.patch(
        f"{env.root}/nodes/{a['id']}",
        json={"properties": {env.linkedin: _value(SECRET_VALUE)}},
        headers={**env.admin.headers, "If-Match": f'"{a["version"]}"'},
    )
    assert patched.status_code == 200, patched.text
    assert (await env.resolve(missing, "done")).json()["status"] == "done"

    rows = await owner_db.fetch(
        "SELECT command, field_keys FROM audit_event WHERE command = 'graph.resolve_task'",
        workspace_id=env.ws,
    )
    assert len(rows) == 3 and all(r["field_keys"] == ["status"] for r in rows)


async def test_same_merges_the_duplicate_into_the_other_record(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    company = next(
        c
        for c in (
            await client.get(f"{env.root}/group-categories", headers=env.admin.cookies)
        ).json()
        if c["name"] == "Company"
    )
    r = await client.patch(
        f"{env.root}/group-categories/{company['id']}",
        json={"node_type_ids": [env.person["id"]]},
        headers={**env.admin.headers, "If-Match": f'"{company["version"]}"'},
    )
    assert r.status_code == 200, r.text
    await env.post("/groups", {"name": "Acme", "category_id": company["id"]})
    kept = await env.node(
        "Alice Martin",
        aliases=["Ally"],
        properties={env.title: _value("Head of data")},
    )
    dup = await env.node(
        "A. Martin",
        aliases=["ally", "AM"],
        groups=["Acme"],
        power_interest="manage_closely",
        properties={env.title: _value("Data lead"), env.linkedin: _value(SECRET_VALUE)},
    )
    bob = await env.node("Bob Stone")
    carol = await env.node("Carol Reed")
    for source, target in ((dup, bob), (carol, dup), (kept, bob), (dup, kept)):
        await env.post(
            "/relationships",
            {
                "relationship_type_key": env.rel_key,
                "source_id": source["id"],
                "target_id": target["id"],
            },
        )
    task = await env.task(kind="same_records", related=ref(dup), other=ref(kept))

    dup = await env.get_node(dup["id"])
    kept = await env.get_node(kept["id"])
    # The merge runs only on the records the person reviewed.
    unreviewed = await env.resolve(task, "same")
    assert unreviewed.status_code == 422 and unreviewed.json()["code"] == "versions_required"
    stale = await env.resolve(
        task, "same", related_version=dup["version"] + 5, other_version=kept["version"]
    )
    assert stale.status_code == 409
    resolved = await env.resolve(
        task, "same", related_version=dup["version"], other_version=kept["version"]
    )
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["status"] == "done"

    merged = await env.get_node(kept["id"])
    assert sorted(merged["aliases"]) == ["A. Martin", "AM", "Ally"]
    assert merged["properties"][env.title]["value"] == "Head of data"  # known: kept
    assert merged["properties"][env.linkedin]["value"] == SECRET_VALUE  # unknown: copied
    assert merged["groups"] == ["Acme"]
    assert merged["power_interest"] == "manage_closely"
    archived = await env.get_node(dup["id"])
    assert archived["lifecycle"] == "archived"

    rels = (
        await client.get(f"{env.root}/nodes/{kept['id']}/relationships", headers=env.admin.cookies)
    ).json()
    links = sorted((r["direction"], r["other"]["id"]) for r in rels)
    # kept->bob existed already (not copied); carol->kept moved; the dup<->kept link is dropped.
    assert links == sorted([("outgoing", bob["id"]), ("incoming", carol["id"])])
    assert all(r["lifecycle"] == "active" for r in rels)

    rows = await owner_db.fetch(
        "SELECT target_ids, field_keys, CAST(audit_event.* AS text) AS everything "
        "FROM audit_event WHERE command = 'graph.merge_nodes'",
        workspace_id=env.ws,
    )
    assert len(rows) == 1
    assert {kept["id"], dup["id"]} <= {str(i) for i in rows[0]["target_ids"]}
    for secret in (SECRET_VALUE, "A. Martin", "Alice Martin", "Data lead", "Acme"):
        assert secret not in rows[0]["everything"]

    # Different types, or a record already gone, cannot be merged.
    org = await env.post("/node-types", {"label": "Company"})
    acme = await env.post("/nodes", {"node_type_key": org["key"], "display_name": "Acme Ltd"})
    other_type = await env.task(kind="same_records", related=ref(bob), other=ref(carol))
    async with owner_db.connect(env.ws) as conn:  # a legacy row pointing at another type
        await conn.execute(text("ALTER TABLE task NO FORCE ROW LEVEL SECURITY"))
        await conn.execute(
            text("UPDATE task SET other_node_id = :o WHERE id = :t"),
            {"o": acme["id"], "t": other_type["id"]},
        )
        await conn.execute(text("ALTER TABLE task FORCE ROW LEVEL SECURITY"))
    refused = await env.resolve(
        other_type,
        "same",
        related_version=(await env.get_node(bob["id"]))["version"],
        other_version=acme["version"],
    )
    assert refused.status_code == 422 and refused.json()["code"] == "cannot_merge"
    assert (await env.get_node(bob["id"]))["lifecycle"] == "active"


async def test_backfill_sets_kinds_on_legacy_tasks_per_workspace(
    client: AsyncClient, owner_db: OwnerDB
) -> None:
    env = await _env(client)
    twin = await _env(client)  # same names in another workspace must never be linked
    a, b = await env.node("Alice Martin"), await env.node("A. Martin")
    await twin.node("Alice Martin")
    await twin.node("A. Martin")
    c1, c2 = await env.node("Dana Cole"), await env.node("Dana Cole")
    solo = await env.node("Eve Lin")
    spec = importlib.util.spec_from_file_location("m0043", MIGRATION)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    titles = {
        "same": "Check whether A. Martin and Alice Martin are the same person",
        "twin": "Check whether Dana Cole and Dana Cole are the same person",
        "unknown": "Check whether Nobody and Alice Martin are the same person",
        "missing": "Complete Eve Lin: add LinkedIn, Job title",
        "plain": "Complete the report: add charts",
    }
    async with owner_db.connect(env.ws) as conn:
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY"))
        for name, title in titles.items():
            await conn.execute(
                text(
                    "INSERT INTO task (workspace_id, title, status, related_node_id) "
                    "VALUES (:ws, :title, 'open', :related)"
                ),
                {
                    "ws": env.ws,
                    "title": title,
                    "related": solo["id"] if name == "missing" else None,
                },
            )
        for statement in migration.BACKFILL_SQL:
            await conn.execute(text(statement))
        for table in migration.BACKFILL_TABLES:
            await conn.execute(text(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY"))
    tasks = {
        t["title"]: t
        for t in (await client.get(f"{env.root}/tasks", headers=env.admin.cookies)).json()
    }
    same = tasks[titles["same"]]
    assert (same["kind"], same["related_node_id"], same["other_node_id"]) == (
        "same_records",
        b["id"],
        a["id"],
    )
    twin_task = tasks[titles["twin"]]
    assert (twin_task["related_node_id"], twin_task["other_node_id"]) == (c2["id"], c1["id"])
    assert tasks[titles["unknown"]]["kind"] == "general"
    missing = tasks[titles["missing"]]
    assert missing["kind"] == "missing_fields"
    assert sorted(missing["missing_keys"]) == sorted([env.linkedin, env.title])
    assert tasks[titles["plain"]]["kind"] == "general"


async def test_a_same_records_task_keeps_its_records(client: AsyncClient) -> None:
    env = await _env(client)
    dup = await env.node("Ann Lee")
    kept = await env.node("Ann Lee")
    other = await env.node("Bob Stone")
    task = await env.task(kind="same_records", related=ref(dup), other=ref(kept))
    moved = await client.patch(
        f"{env.root}/tasks/{task['id']}",
        json={
            "title": task["title"],
            "status": "open",
            "related_node_id": other["id"],
            "expected_version": task["version"],
        },
        headers=env.admin.headers,
    )
    assert moved.status_code == 422 and moved.json()["code"] == "task_record_fixed"
