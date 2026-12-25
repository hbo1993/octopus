"""Group categories (one value per category per record), built-in Event, Milestone and Person
types, and the per-type "Can have events / milestones" flags."""

from __future__ import annotations

import uuid
from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB, group_category
from tests.test_workspaces import create_ws


async def _setup(client: AsyncClient) -> tuple[str, SignedInUser, dict[str, Any]]:
    admin = await create_test_session("admin@synthetic.test")
    root = f"/api/v1/workspaces/{await create_ws(client, admin)}"
    # An ordinary type (the workspace also has the built-in Person type).
    person = await client.post(
        f"{root}/node-types", json={"label": "Contact"}, headers=admin.headers
    )
    assert person.status_code == 201, person.text
    return root, admin, person.json()


async def _member(client: AsyncClient, root: str, admin: SignedInUser, role: str) -> SignedInUser:
    user = await create_test_session(f"{role}@synthetic.test")
    r = await client.post(
        f"{root}/members",
        json={"email": user.email, "role": role, "reason": "Synthetic setup"},
        headers=admin.headers,
    )
    assert r.status_code == 201, r.text
    return user


async def _categories(client: AsyncClient, root: str, user: SignedInUser) -> list[dict[str, Any]]:
    r = await client.get(f"{root}/group-categories", headers=user.cookies)
    assert r.status_code == 200, r.text
    return list(r.json())


async def _types(client: AsyncClient, root: str, user: SignedInUser) -> dict[str, dict[str, Any]]:
    return {
        t["key"]: t for t in (await client.get(f"{root}/node-types", headers=user.cookies)).json()
    }


async def _node(
    client: AsyncClient, root: str, user: SignedInUser, type_key: str, name: str, **extra: Any
) -> Any:
    return await client.post(
        f"{root}/nodes",
        json={"node_type_key": type_key, "display_name": name, **extra},
        headers=user.headers,
    )


async def _patch_node(
    client: AsyncClient, root: str, user: SignedInUser, node: dict[str, Any], body: dict[str, Any]
) -> Any:
    return await client.patch(
        f"{root}/nodes/{node['id']}",
        json=body,
        headers={**user.headers, "If-Match": f'"{node["version"]}"'},
    )


async def test_new_workspace_has_company_category_and_built_in_types(client: AsyncClient) -> None:
    root, admin, person = await _setup(client)
    categories = await _categories(client, root, admin)
    assert [c["name"] for c in categories] == ["Company", "Power & interest"]
    company, power = categories
    built_in_person = (await _types(client, root, admin))["person"]
    assert built_in_person["is_person"] and built_in_person["label"] == "Person"
    # Company is built in and always applies to the Person type.
    assert company["built_in"] == "company"
    assert company["node_type_ids"] == [built_in_person["id"]]
    assert [v["name"] for v in company["values"]] == ["Unit8"]
    assert company["values"][0]["key"] is None and company["values"][0]["id"]
    assert power == {
        "id": None,
        "built_in": "power_interest",
        "name": "Power & interest",
        "node_type_ids": [built_in_person["id"]],  # the Person type always has power / interest
        "version": 0,
        "values": [
            {"id": None, "key": k, "name": n, "orientation": "vertical", "version": 0}
            for k, n in (
                ("manage_closely", "Manage closely"),
                ("keep_satisfied", "Keep satisfied"),
                ("keep_informed", "Keep informed"),
                ("monitor", "Monitor"),
            )
        ],
    }
    groups = (await client.get(f"{root}/groups", headers=admin.cookies)).json()
    assert groups[0]["category_id"] == company["id"]

    types = await _types(client, root, admin)
    assert types["event"]["is_event"] and types["event"]["label"] == "Event"
    assert types["milestone"]["is_milestone"] and types["milestone"]["label"] == "Milestone"
    assert person["can_have_events"] is True and person["can_have_milestones"] is True
    second = await client.post(
        f"{root}/node-types", json={"label": "Meeting", "is_event": True}, headers=admin.headers
    )
    assert second.status_code == 422 and second.json()["code"] == "built_in_type_exists"
    assert second.json()["detail"] == "Event is built in: this workspace already has an Event type."
    goal = await client.post(
        f"{root}/node-types", json={"label": "Goal", "is_milestone": True}, headers=admin.headers
    )
    assert goal.status_code == 422 and goal.json()["code"] == "built_in_type_exists"
    turned = await client.patch(
        f"{root}/node-types/{person['id']}",
        json={"is_event": True},
        headers={**admin.headers, "If-Match": f'"{person["version"]}"'},
    )
    assert turned.status_code == 422 and turned.json()["code"] == "built_in_type_exists"

    pi = await client.patch(
        f"{root}/node-types/{person['id']}",
        json={"has_power_interest": True},
        headers={**admin.headers, "If-Match": f'"{person["version"]}"'},
    )
    assert pi.status_code == 200, pi.text
    assert set((await _categories(client, root, admin))[-1]["node_type_ids"]) == {
        built_in_person["id"],
        person["id"],
    }


async def test_category_crud_roles_and_isolation(client: AsyncClient) -> None:
    root, admin, person = await _setup(client)
    editor = await _member(client, root, admin, "editor")
    viewer = await _member(client, root, admin, "viewer")
    created = await client.post(
        f"{root}/group-categories",
        json={"name": "Region", "node_type_ids": [person["id"], person["id"]]},
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    region = created.json()
    assert region["node_type_ids"] == [person["id"]] and region["values"] == []
    assert [c["name"] for c in await _categories(client, root, viewer)] == [
        "Company",
        "Region",
        "Power & interest",
    ]

    for user in (editor, viewer):
        denied = await client.post(
            f"{root}/group-categories", json={"name": "Other"}, headers=user.headers
        )
        assert denied.status_code == 403
        denied = await client.patch(
            f"{root}/group-categories/{region['id']}",
            json={"name": "Other"},
            headers={**user.headers, "If-Match": '"1"'},
        )
        assert denied.status_code == 403

    for name, code in (
        ("region", "duplicate_category"),
        ("power & INTEREST", "reserved_category_name"),
    ):
        r = await client.post(
            f"{root}/group-categories", json={"name": name}, headers=admin.headers
        )
        assert r.status_code == 422 and r.json()["code"] == code, r.text
    unknown = await client.post(
        f"{root}/group-categories",
        json={"name": "Other", "node_type_ids": [str(uuid.uuid4())]},
        headers=admin.headers,
    )
    assert unknown.status_code == 422 and unknown.json()["code"] == "unknown_node_type"

    renamed = await client.patch(
        f"{root}/group-categories/{region['id']}",
        json={"name": "Area", "node_type_ids": []},
        headers={**admin.headers, "If-Match": '"1"'},
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Area" and renamed.json()["version"] == 2
    stale = await client.patch(
        f"{root}/group-categories/{region['id']}",
        json={"name": "Stale"},
        headers={**admin.headers, "If-Match": '"1"'},
    )
    assert stale.status_code == 409
    clash = await client.patch(
        f"{root}/group-categories/{region['id']}",
        json={"name": "Company"},
        headers={**admin.headers, "If-Match": '"2"'},
    )
    assert clash.status_code == 422 and clash.json()["code"] == "duplicate_category"

    # Groups need a category of this workspace.
    missing = await client.post(f"{root}/groups", json={"name": "North"}, headers=admin.headers)
    assert missing.status_code == 422
    value = await client.post(
        f"{root}/groups", json={"name": "North", "category_id": region["id"]}, headers=admin.headers
    )
    assert value.status_code == 201 and value.json()["category_id"] == region["id"]
    company = (await _categories(client, root, admin))[0]
    moved = await client.patch(
        f"{root}/groups/{value.json()['id']}",
        json={"name": "North", "category_id": company["id"]},
        headers={**admin.headers, "If-Match": '"1"'},
    )
    assert moved.status_code == 200 and moved.json()["category_id"] == company["id"]

    # Another workspace's category behaves as if it did not exist.
    other = await create_test_session("other@synthetic.test")
    other_root = f"/api/v1/workspaces/{await create_ws(client, other, 'Other WS')}"
    foreign = (await _categories(client, other_root, other))[0]
    r = await client.patch(
        f"{root}/group-categories/{foreign['id']}",
        json={"name": "Taken"},
        headers={**admin.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 404
    r = await client.post(
        f"{root}/groups",
        json={"name": "Foreign", "category_id": foreign["id"]},
        headers=admin.headers,
    )
    assert r.status_code == 422 and r.json()["code"] == "unknown_category"
    assert "Taken" not in [c["name"] for c in await _categories(client, other_root, other)]


async def test_node_groups_follow_category_rules(client: AsyncClient, owner_db: OwnerDB) -> None:
    root, admin, person = await _setup(client)
    project = (
        await client.post(f"{root}/node-types", json={"label": "Project"}, headers=admin.headers)
    ).json()
    company = (await _categories(client, root, admin))[0]
    r = await client.patch(
        f"{root}/group-categories/{company['id']}",
        json={"node_type_ids": [person["id"]]},
        headers={**admin.headers, "If-Match": '"1"'},
    )
    assert r.status_code == 200, r.text
    for name in ("Acme", "Globex"):
        created = await client.post(
            f"{root}/groups",
            json={"name": name, "category_id": company["id"]},
            headers=admin.headers,
        )
        assert created.status_code == 201
    await group_category(client, root, admin, "Team", [person["id"]], ("Blue",))

    wrong_type = await _node(client, root, admin, project["key"], "Apollo", groups=["Acme"])
    assert wrong_type.status_code == 422
    assert wrong_type.json()["code"] == "group_not_for_type"
    assert wrong_type.json()["detail"] == "Company doesn't apply to Project."
    two = await _node(client, root, admin, person["key"], "Ada", groups=["Acme", "Globex"])
    assert two.status_code == 422 and two.json()["code"] == "one_value_per_category"
    assert two.json()["detail"] == "Choose one Company value."
    ada = await _node(client, root, admin, person["key"], "Ada", groups=["Acme", "Blue"])
    assert ada.status_code == 201, ada.text
    node = ada.json()
    second = await _patch_node(client, root, admin, node, {"groups": ["Acme", "Globex", "Blue"]})
    assert second.status_code == 422 and second.json()["code"] == "one_value_per_category"
    switched = await _patch_node(client, root, admin, node, {"groups": ["Globex", "Blue"]})
    assert switched.status_code == 200, switched.text
    node = switched.json()

    # Legacy data: a record that already holds two values of one category keeps them.
    async with owner_db.connect(uuid.UUID(root.rsplit("/", 1)[1])) as conn:
        await conn.execute(
            text("UPDATE node SET groups = ARRAY['Acme', 'Globex', 'Blue'] WHERE id = :id"),
            {"id": node["id"]},
        )
    node = (await client.get(f"{root}/nodes/{node['id']}", headers=admin.cookies)).json()
    renamed = await _patch_node(client, root, admin, node, {"display_name": "Ada L."})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["groups"] == ["Acme", "Globex", "Blue"]
    node = renamed.json()
    same = await _patch_node(client, root, admin, node, {"groups": ["Globex", "Acme", "Blue"]})
    assert same.status_code == 200, same.text
    node = same.json()
    dropped_other = await _patch_node(client, root, admin, node, {"groups": ["Acme", "Globex"]})
    assert dropped_other.status_code == 200, dropped_other.text
    node = dropped_other.json()
    # Narrowing to one value is allowed; adding a third is not.
    async with owner_db.connect(uuid.UUID(root.rsplit("/", 1)[1])) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_group (workspace_id, name, category_id) "
                "VALUES (:ws, 'Initech', :c)"
            ),
            {"ws": root.rsplit("/", 1)[1], "c": company["id"]},
        )
    third = await _patch_node(client, root, admin, node, {"groups": ["Acme", "Globex", "Initech"]})
    assert third.status_code == 422 and third.json()["code"] == "one_value_per_category"
    one = await _patch_node(client, root, admin, node, {"groups": ["Acme"]})
    assert one.status_code == 200 and one.json()["groups"] == ["Acme"]

    # Removing the type from the category keeps the values records hold.
    company = (await _categories(client, root, admin))[0]
    r = await client.patch(
        f"{root}/group-categories/{company['id']}",
        json={"node_type_ids": []},
        headers={**admin.headers, "If-Match": f'"{company["version"]}"'},
    )
    assert r.status_code == 200
    node = one.json()
    kept = await _patch_node(client, root, admin, node, {"groups": ["Acme", "Blue"]})
    assert kept.status_code == 200 and kept.json()["groups"] == ["Acme", "Blue"]
    node = kept.json()
    newly = await _patch_node(client, root, admin, node, {"groups": ["Globex", "Blue"]})
    assert newly.status_code == 422 and newly.json()["code"] == "group_not_for_type"


async def _link(
    client: AsyncClient, root: str, user: SignedInUser, rel_key: str, source: str, target: str
) -> Any:
    return await client.post(
        f"{root}/relationships",
        json={"relationship_type_key": rel_key, "source_id": source, "target_id": target},
        headers=user.headers,
    )


async def test_can_have_events_and_milestones(client: AsyncClient) -> None:
    root, admin, _ = await _setup(client)
    created = await client.post(
        f"{root}/node-types",
        json={"label": "Supplier", "can_have_events": False, "can_have_milestones": False},
        headers=admin.headers,
    )
    assert created.status_code == 201, created.text
    supplier = created.json()
    assert supplier["can_have_events"] is False and supplier["can_have_milestones"] is False
    for label, extra in (("Involves", {}), ("Has owner", {"is_ownership": True})):
        r = await client.post(
            f"{root}/relationship-types",
            json={
                "label": label,
                "forward_label": label.lower(),
                "inverse_label": f"{label.lower()} of",
                **extra,
            },
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    acme = (await _node(client, root, admin, supplier["key"], "Acme")).json()
    event = (await _node(client, root, admin, "event", "Kickoff", starts_on="2027-01-04")).json()
    goal = (await _node(client, root, admin, "milestone", "Go live", starts_on="2027-02-01")).json()

    r = await _link(client, root, admin, "involves", event["id"], acme["id"])
    assert r.status_code == 422 and r.json()["code"] == "events_not_allowed"
    assert r.json()["detail"] == (
        "Supplier can't have events linked. Turn on Can have events for it."
    )
    r = await _link(client, root, admin, "involves", acme["id"], event["id"])
    assert r.status_code == 422 and r.json()["code"] == "events_not_allowed"
    r = await _link(client, root, admin, "involves", goal["id"], acme["id"])
    assert r.status_code == 422 and r.json()["code"] == "milestones_not_allowed"
    owner = await _link(client, root, admin, "has_owner", goal["id"], acme["id"])
    assert owner.status_code == 201, owner.text
    between = await _link(client, root, admin, "involves", event["id"], goal["id"])
    assert between.status_code == 201, between.text

    r = await client.patch(
        f"{root}/node-types/{supplier['id']}",
        json={"can_have_events": True},
        headers={**admin.headers, "If-Match": f'"{supplier["version"]}"'},
    )
    assert r.status_code == 200 and r.json()["can_have_events"] is True
    r = await _link(client, root, admin, "involves", event["id"], acme["id"])
    assert r.status_code == 201, r.text
    link = r.json()
    # Turning it off again never touches the existing link.
    types = await _types(client, root, admin)
    r = await client.patch(
        f"{root}/node-types/{types['supplier']['id']}",
        json={"can_have_events": False},
        headers={**admin.headers, "If-Match": f'"{types["supplier"]["version"]}"'},
    )
    assert r.status_code == 200
    rels = await client.get(f"{root}/nodes/{acme['id']}/relationships", headers=admin.cookies)
    assert rels.status_code == 200
    assert link["id"] in [rel["id"] for rel in rels.json()]
