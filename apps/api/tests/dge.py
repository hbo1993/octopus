"""Load the synthetic DGE ontology fixture through the normal ontology HTTP commands.

`fixtures/synthetic/dge/ontology.json` is the single committed source (plan M1.3 decision 8);
nothing is inserted directly, so every type goes through dispatch(), policy, validation and audit.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from httpx import AsyncClient

from tests.conftest import SignedInUser

DGE_ONTOLOGY = (
    Path(__file__).resolve().parents[3] / "fixtures" / "synthetic" / "dge" / "ontology.json"
)


def read_dge_ontology() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(DGE_ONTOLOGY.read_text())
    return data


async def _post(client: AsyncClient, url: str, body: dict[str, Any], admin: SignedInUser) -> Any:
    r = await client.post(url, json=body, headers=admin.headers)
    assert r.status_code == 201, f"{url}: {r.status_code} {r.text}"
    return r.json()


async def load_dge_ontology(client: AsyncClient, ws: str, admin: SignedInUser) -> dict[str, str]:
    """Create every node type, property and relationship type; return key -> id.

    Node and relationship type keys map directly; properties map as `<type_key>.<property_key>`
    and association participant roles as `<type_key>.participants.<role_key>`. Node type flags,
    `is_temporal`, context types, cardinality and duplicate policy are sent as written in the
    fixture; participant defs are posted after the relationship types they are bound to.
    """
    data = read_dge_ontology()
    root = f"/api/v1/workspaces/{ws}"
    ids: dict[str, str] = {}

    def remember(key: str, value: str) -> None:
        assert key not in ids, f"duplicate fixture key {key!r}"
        ids[key] = value

    existing = {
        t["key"]: t for t in (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    }
    for node_type in data["node_types"]:
        body = {k: v for k, v in node_type.items() if k not in ("properties", "participants")}
        built_in = existing.get(node_type["key"])
        if built_in is not None and any(
            body.get(f) for f in ("is_event", "is_milestone", "is_person")
        ):
            # Event and Milestone are built in (seeded with the workspace): dress them instead.
            changes = {
                k: v
                for k, v in body.items()
                if k not in ("key", "is_event", "is_milestone", "is_person")
            }
            r = await client.patch(
                f"{root}/node-types/{built_in['id']}",
                json=changes,
                headers={**admin.headers, "If-Match": f'"{built_in["version"]}"'},
            )
            assert r.status_code == 200, r.text
            created = r.json()
        else:
            created = await _post(client, f"{root}/node-types", body, admin)
        assert created["key"] == node_type["key"]
        remember(node_type["key"], str(created["id"]))
        for prop in node_type.get("properties", []):
            out = await _post(client, f"{root}/node-types/{created['id']}/properties", prop, admin)
            assert out["key"] == prop["key"]
            remember(f"{node_type['key']}.{prop['key']}", str(out["id"]))

    for rel_type in data["relationship_types"]:
        lists = ("source_types", "target_types", "context_types")
        body = {k: v for k, v in rel_type.items() if k not in lists}
        for side in ("source", "target"):
            keys = rel_type.get(f"{side}_types")
            body[f"{side}_type_ids"] = None if keys is None else [ids[k] for k in keys]
        if (context := rel_type.get("context_types")) is not None:
            body["context_type_ids"] = [ids[k] for k in context]
        created = await _post(client, f"{root}/relationship-types", body, admin)
        assert created["key"] == rel_type["key"]
        remember(rel_type["key"], str(created["id"]))

    for node_type in data["node_types"]:
        type_id = ids[node_type["key"]]
        for part in node_type.get("participants", []):
            body = {k: v for k, v in part.items() if k != "relationship_type"}
            body["relationship_type_id"] = ids[part["relationship_type"]]
            out = await _post(client, f"{root}/node-types/{type_id}/participants", body, admin)
            assert out["role_key"] == part["role_key"]
            remember(f"{node_type['key']}.participants.{part['role_key']}", str(out["id"]))

    return ids
