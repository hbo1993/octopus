"""Display 1: a short text field kept equal to each record's name (PO, 2027-01-01)."""

from __future__ import annotations

from typing import Any

from tests.test_property_delete_order import PROPS, W, val, w  # noqa: F401 - the fixture

__all__ = ["w"]


async def _set_primary(w: W, nt: dict[str, Any], prop_id: str | None) -> Any:
    return await w.client.patch(
        f"{w.root}/node-types/{nt['id']}",
        json={"primary_display_property_id": prop_id},
        headers={**w.admin.headers, "If-Match": f'"{nt["version"]}"'},
    )


async def _patch(w: W, node: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    r = await w.client.patch(
        f"{w.root}/nodes/{node['id']}",
        json=body,
        headers={**w.admin.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _value(node: dict[str, Any], key: str) -> Any:
    return (node["properties"].get(key) or {}).get("value")


async def test_choosing_display1_syncs_existing_records(w: W) -> None:
    nt = await w.node_type("Organisation", PROPS)
    with_value = await w.node(nt["key"], "Synthetic Old Name", {"title": val("Synthetic Acronym")})
    without = await w.node(nt["key"], "Synthetic Kept Name", {})
    _, title = w.prop_url(nt, "title")
    r = await _set_primary(w, nt, title["id"])
    assert r.status_code == 200, r.text
    assert r.json()["primary_display_property_id"] == title["id"]
    renamed = await w.get_node(with_value["id"])
    assert renamed["display_name"] == "Synthetic Acronym"
    filled = await w.get_node(without["id"])
    assert filled["display_name"] == "Synthetic Kept Name"
    assert _value(filled, "title") == "Synthetic Kept Name"


async def test_name_and_display1_field_stay_in_sync(w: W) -> None:
    nt = await w.node_type("Organisation", PROPS)
    _, title = w.prop_url(nt, "title")
    assert (await _set_primary(w, nt, title["id"])).status_code == 200
    # Create: a name alone fills the field; the field wins over a different name.
    a = await w.node(nt["key"], "Synthetic Alpha", {})
    assert _value(a, "title") == "Synthetic Alpha"
    b = await w.node(nt["key"], "Synthetic Typed", {"title": val("Synthetic Beta")})
    assert b["display_name"] == "Synthetic Beta"
    # Renaming updates the field; editing the field renames the record.
    a = await _patch(w, a, {"display_name": "Synthetic Alpha Two"})
    assert _value(a, "title") == "Synthetic Alpha Two"
    a = await _patch(w, a, {"properties": {"title": val("Synthetic Alpha Three")}})
    assert a["display_name"] == "Synthetic Alpha Three"
    # Clearing the field keeps the name (a record always has one).
    a = await _patch(w, a, {"properties": {"title": None}})
    assert a["display_name"] == "Synthetic Alpha Three"


async def test_display1_must_be_short_text_of_the_type(w: W) -> None:
    nt = await w.node_type("Organisation", [*PROPS, {"label": "Notes", "datatype": "long_text"}])
    _, notes = w.prop_url(nt, "notes")
    r = await _set_primary(w, nt, notes["id"])
    assert r.status_code == 422, r.text
    assert "invalid_primary_display_property" in r.text
    other = await w.node_type("Project", PROPS)
    _, foreign = w.prop_url(other, "title")
    r = await _set_primary(w, nt, foreign["id"])
    assert r.status_code == 422, r.text


async def test_deleting_the_display1_field_clears_it(w: W) -> None:
    nt = await w.node_type("Organisation", PROPS)
    _, title = w.prop_url(nt, "title")
    assert (await _set_primary(w, nt, title["id"])).status_code == 200
    nt = await w.get_type(nt["id"])
    impact = (await w.impact(nt, "title")).json()
    r = await w.delete(nt, "title", impact["fingerprint"])
    assert r.status_code == 200, r.text
    assert (await w.get_type(nt["id"]))["primary_display_property_id"] is None
