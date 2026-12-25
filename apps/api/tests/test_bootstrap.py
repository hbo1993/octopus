"""Workspace bootstrap from a file: parsing, schema proposal, approval, resolution, batches."""

from __future__ import annotations

import base64
import io
import json
import zipfile
from datetime import date
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from openpyxl import Workbook
from pydantic import SecretStr
from sqlalchemy import text

from octopus.modules.ai.anthropic import AnthropicProvider
from octopus.modules.ai.budget import PilotBudget
from octopus.modules.bootstrap.infer import local_analysis
from octopus.modules.bootstrap.ingest import parse
from octopus.modules.bootstrap.models import RecordCandidate, Span
from octopus.modules.bootstrap.resolve import ExistingNode, resolve
from octopus.modules.bootstrap.values import infer_datatype, to_input
from octopus.platform.errors import ValidationFailed
from tests.conftest import SignedInUser, create_test_session
from tests.helpers import OwnerDB
from tests.test_workspaces import create_ws


async def _own_types(
    client: httpx.AsyncClient, root: str, user: SignedInUser
) -> list[dict[str, Any]]:
    """Node types other than the built-in Event, Milestone and Person that every workspace has."""
    types = (await client.get(f"{root}/node-types", headers=user.cookies)).json()
    return [t for t in types if t["key"] not in ("event", "milestone", "person")]


async def _apply(
    client: httpx.AsyncClient,
    root: str,
    actor: SignedInUser,
    draft: dict[str, Any],
    approved: list[str] | None = None,
) -> dict[str, Any]:
    response = await client.post(
        f"{root}/change-sets/{draft['id']}/apply",
        json={
            "fingerprint": draft["fingerprint"],
            "approve": approved
            if approved is not None
            else [item["id"] for item in draft["items"]],
        },
        headers=actor.headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


def sales_workbook() -> bytes:
    book = Workbook()
    accounts = book.active
    assert accounts is not None
    accounts.title = "Accounts"
    accounts.append(["Account name", "Industry", "Region", "Annual revenue (CHF)", "Website"])
    accounts.append(["Northwind Energy", "Energy", "EMEA", "CHF 4.2M", "www.northwind.example"])
    accounts.append(["Contoso Bank", "Banking", "EMEA", "CHF 12M", "https://contoso.example"])
    accounts.append(["Fabrikam Retail", "Retail", "APAC", "CHF 800k", "www.fabrikam.example"])
    contacts = book.create_sheet("Contacts")
    contacts.append(["Name", "Title", "Account", "Email", "Reports to", "Influence"])
    contacts.append(
        ["Dr. Ana Ruiz", "CTO", "Northwind Energy", "ana@northwind.example", "", "High"]
    )
    contacts.append(
        [
            "Ben Okafor",
            "Head of Data",
            "Northwind Energy",
            "ben@nw.example",
            "Dr. Ana Ruiz",
            "Medium",
        ]
    )
    contacts.append(["Chloé Martin", "CFO", "Contoso Bank", "chloe@contoso.example", "", "High"])
    contacts.append(["Eva Novak", "Procurement", "Fabrikam Retail", "eva@fab.example", "", "Low"])
    deals = book.create_sheet("Opportunities")
    deals.append(["Opportunity", "Account", "Stage", "Value", "Close date", "Champion"])
    deals.append(
        [
            "Data mesh rollout",
            "Northwind Energy",
            "Proposal",
            "CHF 450k",
            date(2027, 3, 31),
            "Ben Okafor",
        ]
    )
    deals.append(
        [
            "Hourly reporting",
            "Contoso Bank",
            "Discovery",
            "CHF 300k",
            date(2027, 6, 30),
            "Chloé Martin",
        ]
    )
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _zip(files: dict[str, str]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return out.getvalue()


# --- parsing and inference (no database) ---------------------------------------------------


def test_spreadsheet_becomes_typed_schema_and_quoted_records() -> None:
    document = parse("sales.xlsx", sales_workbook())
    schema, extraction = local_analysis(document)
    types = {node.ref: node for node in schema.node_types}
    assert set(types) == {"account", "contact", "opportunity"}
    account = {p.label: p for p in types["account"].properties}
    assert account["Annual revenue (CHF)"].datatype == "money"
    assert account["Annual revenue (CHF)"].currency == "CHF"
    assert account["Website"].datatype == "url"
    assert {g.name for g in schema.groups} >= {"EMEA", "APAC"}
    contact = {p.label: p for p in types["contact"].properties}
    assert contact["Email"].is_personal_data
    assert contact["Influence"].datatype == "single_select"
    opportunity = {p.label: p for p in types["opportunity"].properties}
    assert opportunity["Stage"].datatype == "single_select"
    assert opportunity["Close date"].datatype == "date"
    relationships = {(r.forward_label, tuple(r.source_refs)): r for r in schema.relationship_types}
    assert relationships[("champion", ("opportunity",))].medpicc == "champion"
    assert relationships[("reports to", ("contact",))].target_refs == ["contact"]
    for record in extraction.records:
        assert document.text[record.span.start : record.span.end] == record.span.quote
        assert record.name in record.span.quote
    for link in extraction.links:
        assert document.text[link.span.start : link.span.end] == link.span.quote


def test_word_powerpoint_and_csv_are_read_as_text_and_tables() -> None:
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    docx = _zip(
        {
            "word/document.xml": f"<w:document {w}><w:body>"
            "<w:p><w:r><w:t>Entity: Atlas | Project | Data platform</w:t></w:r></w:p>"
            "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc></w:tr>"
            "<w:tr><w:tc><w:p><w:r><w:t>Riley</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
            "</w:body></w:document>"
        }
    )
    document = parse("brief.docx", docx)
    assert "Entity: Atlas | Project | Data platform" in document.text
    assert document.tables[0].rows == [["Riley"]]
    a = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
    pptx = _zip({"ppt/slides/slide2.xml": f"<p {a}><a:p><a:t>Sponsor: Dana</a:t></a:p></p>"})
    assert "Sponsor: Dana" in parse("deck.pptx", pptx).text
    csv = parse("people.csv", b"Name;Team\nRiley;Data\nSam;Data\n")
    assert csv.tables[0].headers == ["Name", "Team"]


def test_untrusted_files_are_bounded() -> None:
    with pytest.raises(ValidationFailed):
        parse("notes.exe", b"x")
    entity = '<!DOCTYPE d [<!ENTITY a "aaaa">]><d>&a;</d>'
    with pytest.raises(ValidationFailed):
        parse("bad.docx", _zip({"word/document.xml": entity}))
    with pytest.raises(ValidationFailed):
        parse("big.txt", b"x" * (10 * 1024 * 1024 + 1))
    with pytest.raises(ValidationFailed):
        parse("broken.xlsx", b"not a zip")


def test_values_convert_to_property_inputs() -> None:
    assert infer_datatype("Close", ["2027-01-31", "31.03.2027", "Q2 2027"])[0] == "date"
    assert to_input("money", "CHF 1'200", currency=None) == {
        "state": "value",
        "value": {"amount": "1200", "currency": "CHF"},
    }
    assert to_input("number", "2.5k") == {"state": "value", "value": "2500"}
    assert to_input("text_list", "- Owns the platform\n• Runs steering; Hires") == {
        "state": "value",
        "value": ["Owns the platform", "Runs steering", "Hires"],
    }
    assert to_input("text_list", " \n - ") is None
    assert to_input("date", "Q3 2027") == {
        "state": "value",
        "value": {"date": "2027-07-01", "precision": "quarter"},
    }
    assert to_input("single_select", "high", options={"high": "high"}) == {
        "state": "value",
        "value": "high",
    }
    assert to_input("single_select", "Unknown", options={"high": "high"}) is None


def test_resolution_merges_strong_matches_and_asks_about_near_ones() -> None:
    span = Span(start=0, end=1, quote="x")

    def person(name: str, *aliases: str) -> RecordCandidate:
        return RecordCandidate(name=name, type_ref="person", aliases=list(aliases), span=span)

    records = [
        person("Dr. Ana Ruiz"),
        person("Ruiz, Ana"),
        person("ana ruiz"),
        person("Chloé Martin"),
        person("Chloe Martin", "C. Martin"),
        person("B. Okafor"),
        person("Ben Okafor"),
    ]
    resolution = resolve(records, [], {"person": "person"}, {})
    names = sorted(c.name for c in resolution.clusters.values())
    assert len(names) == 4  # Ana x3, Chloé x2, and two Okafor clusters awaiting an answer
    assert [q.other_name for q in resolution.questions] == ["Ben Okafor"]
    assert len(resolution.blocked) == 2
    question = resolution.questions[0].id
    merged = resolve(records, [], {"person": "person"}, {question: "same"})
    assert len(merged.clusters) == 3 and not merged.blocked
    existing = ExistingNode(uuid4(), 1, "person", "Ana Ruiz", (), (), frozenset())
    matched = resolve(records, [existing], {"person": "person"}, {question: "different"})
    assert any(c.existing == existing for c in matched.clusters.values())


# --- API ----------------------------------------------------------------------------------


async def _workspace(client: httpx.AsyncClient) -> tuple[str, SignedInUser]:
    admin = await create_test_session("bootstrap-admin@synthetic.test")
    return f"/api/v1/workspaces/{await create_ws(client, admin)}", admin


async def _member(
    client: httpx.AsyncClient, root: str, admin: SignedInUser, role: str
) -> SignedInUser:
    user = await create_test_session(f"bootstrap-{role}-{uuid4().hex[:6]}@synthetic.test")
    added = await client.post(
        f"{root}/members",
        headers=admin.headers,
        json={"email": user.email, "role": role, "reason": "Bootstrap test"},
    )
    assert added.status_code == 201, added.text
    return user


async def _start(
    client: httpx.AsyncClient,
    root: str,
    actor: SignedInUser,
    data: bytes,
    filename: str = "sales.xlsx",
    **options: Any,
) -> httpx.Response:
    return await client.post(
        f"{root}/bootstrap",
        headers=actor.headers,
        json={
            "request_id": str(uuid4()),
            "filename": filename,
            "content_base64": base64.b64encode(data).decode(),
            **options,
        },
    )


async def _stage_all(
    client: httpx.AsyncClient, root: str, admin: SignedInUser, run: dict[str, Any]
) -> dict[str, Any]:
    for _ in range(10):
        staged = await client.post(
            f"{root}/bootstrap/{run['id']}/stage",
            headers=admin.headers,
            json={"version": run["version"]},
        )
        assert staged.status_code == 200, staged.text
        body = staged.json()
        run = body["run"]
        if body["change_set_id"] is None:
            assert "Everything" in body["message"], body["message"]
            return run
        draft = await client.get(
            f"{root}/change-sets/{body['change_set_id']}", headers=admin.cookies
        )
        assert len(draft.json()["items"]) <= 20
        await _apply(client, root, admin, draft.json())
        run = (await client.get(f"{root}/bootstrap/{run['id']}", headers=admin.cookies)).json()
    raise AssertionError("staging did not finish")


async def _read_and_create(
    client: httpx.AsyncClient,
    root: str,
    admin: Any,
    run: dict[str, Any],
    *,
    me: str | None = None,
    review: Any = None,
) -> dict[str, Any]:
    """The Claude flow: read the whole file, review once, then Create graph."""
    while run["phase"] in ("scanning", "extracting"):
        response = await client.post(
            f"{root}/bootstrap/{run['id']}/advance",
            headers=admin.headers,
            json={"version": run["version"]},
        )
        assert response.status_code == 200, response.text
        run = response.json()
    assert run["phase"] == "schema_review"
    if review is not None:
        run = await review(run)
    created = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"], "me": me},
    )
    assert created.status_code == 200, created.text
    return created.json()


async def _import_items(
    client: httpx.AsyncClient, root: str, admin: Any, run: dict[str, Any]
) -> dict[str, list[dict[str, Any]]]:
    """Every applied item of the import's change sets, by action."""
    by_action: dict[str, list[dict[str, Any]]] = {}
    for batch in run["batches"]:
        change_set = (
            await client.get(f"{root}/change-sets/{batch['change_set_id']}", headers=admin.cookies)
        ).json()
        assert change_set["status"] == "applied", change_set["status"]
        applied = set(change_set["application"]["applied"])
        for item in change_set["items"]:
            if item["id"] in applied:
                by_action.setdefault(item["action"], []).append(item)
    return by_action


async def test_bootstrap_from_spreadsheet_end_to_end(
    client: httpx.AsyncClient, owner_db: OwnerDB
) -> None:
    root, admin = await _workspace(client)
    started = await _start(client, root, admin, sales_workbook())
    assert started.status_code == 200, started.text
    assert started.headers["Cache-Control"] == "no-store"
    run = started.json()
    assert run["phase"] == "schema_review" and run["method"] == "local"
    assert run["schema_changes"] > 10 and not run["problems"]

    editor = await _member(client, root, admin, "editor")
    refused = await client.post(
        f"{root}/bootstrap/{run['id']}/schema",
        headers=editor.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    assert refused.status_code == 404  # runs are private to the member who started them

    proposal = run["proposal"]
    proposed = {n["ref"]: n["has_power_interest"] for n in proposal["node_types"]}
    assert proposed["contact"] is True  # people
    assert proposed["account"] is False and proposed["opportunity"] is False  # things
    for node in proposal["node_types"]:
        if node["ref"] == "contact":
            node["has_power_interest"] = False  # the administrator decides
        if node["ref"] == "account":
            for prop in node["properties"]:
                if prop["label"] == "Website":
                    prop["include"] = False
    for rel in proposal["relationship_types"]:
        if rel["forward_label"] == "account":
            rel["forward_label"], rel["inverse_label"] = "belongs to account", "account of"
    edited = await client.put(
        f"{root}/bootstrap/{run['id']}/proposal",
        headers=admin.headers,
        json={"version": run["version"], "proposal": proposal},
    )
    assert edited.status_code == 200, edited.text
    run = edited.json()
    stale = await client.post(
        f"{root}/bootstrap/{run['id']}/schema",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": "0" * 64},
    )
    assert stale.status_code == 409
    applied = await client.post(
        f"{root}/bootstrap/{run['id']}/schema",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    assert applied.status_code == 200, applied.text
    run = applied.json()
    assert run["phase"] == "staging" and run["schema_changes"] == 0

    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    by_key = {t["key"]: t for t in types}
    assert {"account", "contact", "opportunity"} <= set(by_key)
    # Review edit kept; only the built-in Person type always has power / interest.
    assert not any(t["has_power_interest"] for t in types if not t["is_person"])
    account_props = {p["label"]: p["datatype"] for p in by_key["account"]["properties"]}
    assert account_props["Annual revenue (CHF)"] == "money" and "Website" not in account_props
    rel_types = (await client.get(f"{root}/relationship-types", headers=admin.cookies)).json()
    belongs = next(r for r in rel_types if r["forward_label"] == "belongs to account")
    assert {t["key"] for t in belongs["source_types"]} == {"contact", "opportunity"}
    assert not any(r["forward_label"] == "champion" for r in rel_types)  # MEDPICC field instead
    async with owner_db.connect(UUID(root.rsplit("/", 1)[-1]), admin.user_id) as conn:
        sources = (
            (
                await conn.execute(
                    text(
                        "SELECT DISTINCT source FROM audit_event "
                        "WHERE (command LIKE 'ontology.%' OR command = 'graph.create_group') "
                        # The built-in Event and Milestone types come with the workspace.
                        "AND occurred_at > (SELECT occurred_at FROM audit_event "
                        "WHERE command = 'workspace.create')"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert set(sources) == {"bootstrap"}

    assert run["progress"]["to_create"] == 9
    run = await _stage_all(client, root, admin, run)
    assert run["progress"]["existing"] == 9 and run["progress"]["links_ready"] == 0

    nodes = (
        await client.get(f"{root}/nodes", params={"q": "Ana Ruiz"}, headers=admin.cookies)
    ).json()
    assert [n["display_name"] for n in nodes["items"]] == ["Dr. Ana Ruiz"]
    deal = (
        await client.get(f"{root}/nodes", params={"q": "Data mesh rollout"}, headers=admin.cookies)
    ).json()["items"][0]
    rollout = (await client.get(f"{root}/opportunities/{deal['id']}", headers=admin.cookies)).json()
    assert [c["display_name"] for c in rollout["champion"]] == ["Ben Okafor"]
    deal_node = (await client.get(f"{root}/nodes/{deal['id']}", headers=admin.cookies)).json()
    assert any(v.get("value") == "proposal" for v in deal_node["properties"].values())
    account = (
        await client.get(f"{root}/nodes", params={"q": "Northwind Energy"}, headers=admin.cookies)
    ).json()
    node = (
        await client.get(f"{root}/nodes/{account['items'][0]['id']}", headers=admin.cookies)
    ).json()
    revenue = next(v for k, v in node["properties"].items() if k.startswith("annual_revenue"))
    assert revenue["value"] == {"amount": "4200000", "currency": "CHF"}
    assert "EMEA" in node["groups"] and "Energy" in node["groups"]
    # Each group column becomes a category applying to the imported type.
    categories = (await client.get(f"{root}/group-categories", headers=admin.cookies)).json()
    region = next(c for c in categories if c["name"] == "Region")
    assert {v["name"] for v in region["values"]} == {"EMEA", "APAC"}
    assert region["node_type_ids"] == [node["type"]["id"]]

    again = (await _start(client, root, admin, sales_workbook())).json()
    again = (
        await client.post(
            f"{root}/bootstrap/{again['id']}/schema",
            headers=admin.headers,
            json={"version": again["version"], "fingerprint": again["proposal_fingerprint"]},
        )
    ).json()
    assert again["progress"]["to_create"] == 0
    # The first import left Website out; the second adds it and only fills the missing values.
    staged = (
        await client.post(
            f"{root}/bootstrap/{again['id']}/stage",
            headers=admin.headers,
            json={"version": again["version"]},
        )
    ).json()
    enrich = (
        await client.get(f"{root}/change-sets/{staged['change_set_id']}", headers=admin.cookies)
    ).json()
    assert {item["action"] for item in enrich["items"]} == {"edit_node_fields"}
    assert all(list(item["properties"]) == ["website"] for item in enrich["items"])
    await _apply(client, root, admin, enrich)
    again = (await client.get(f"{root}/bootstrap/{again['id']}", headers=admin.cookies)).json()
    done = await client.post(
        f"{root}/bootstrap/{again['id']}/stage",
        headers=admin.headers,
        json={"version": again["version"]},
    )
    assert done.json()["change_set_id"] is None  # no duplicates and nothing overwritten


async def test_declined_items_are_not_proposed_again(client: httpx.AsyncClient) -> None:
    root, admin = await _workspace(client)
    run = (await _start(client, root, admin, sales_workbook())).json()
    run = (
        await client.post(
            f"{root}/bootstrap/{run['id']}/schema",
            headers=admin.headers,
            json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
        )
    ).json()
    staged = (
        await client.post(
            f"{root}/bootstrap/{run['id']}/stage",
            headers=admin.headers,
            json={"version": run["version"]},
        )
    ).json()
    pending = (
        await client.post(
            f"{root}/bootstrap/{run['id']}/stage",
            headers=admin.headers,
            json={"version": staged["run"]["version"]},
        )
    ).json()
    assert pending["change_set_id"] == staged["change_set_id"]
    assert "open batch" in pending["message"]
    draft = (
        await client.get(f"{root}/change-sets/{staged['change_set_id']}", headers=admin.cookies)
    ).json()
    declined = draft["items"][0]["id"]
    await _apply(client, root, admin, draft, [i["id"] for i in draft["items"][1:]])
    run = (await client.get(f"{root}/bootstrap/{run['id']}", headers=admin.cookies)).json()
    assert run["progress"]["skipped"] >= 1
    following = (
        await client.post(
            f"{root}/bootstrap/{run['id']}/stage",
            headers=admin.headers,
            json={"version": run["version"]},
        )
    ).json()
    if following["change_set_id"]:
        second = (
            await client.get(
                f"{root}/change-sets/{following['change_set_id']}", headers=admin.cookies
            )
        ).json()
        assert declined not in {item["id"] for item in second["items"]}


async def test_bootstrap_access_and_data_rules(
    client: httpx.AsyncClient, app: FastAPI, owner_db: OwnerDB
) -> None:
    root, admin = await _workspace(client)
    viewer = await _member(client, root, admin, "viewer")
    assert (await _start(client, root, viewer, sales_workbook())).status_code == 403
    outsider = await create_test_session("bootstrap-outsider@synthetic.test")
    assert (await _start(client, root, outsider, sales_workbook())).status_code == 404
    editor = await _member(client, root, admin, "editor")
    run = (await _start(client, root, editor, sales_workbook())).json()
    denied = await client.post(
        f"{root}/bootstrap/{run['id']}/schema",
        headers=editor.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    assert denied.status_code == 403  # new types need an administrator
    assert (
        await client.get(f"{root}/bootstrap/{run['id']}", headers=admin.cookies)
    ).status_code == 404
    assert [
        r["id"] for r in (await client.get(f"{root}/bootstrap", headers=editor.cookies)).json()
    ] == [run["id"]]
    assert (await client.get(f"{root}/bootstrap", headers=admin.cookies)).json() == []

    other_root, other_admin = await _workspace(client)
    del other_admin
    assert (
        await client.get(f"{other_root}/bootstrap/{run['id']}", headers=editor.cookies)
    ).status_code == 404

    app.state.llm_mode = "fake"
    claude = await _start(client, root, admin, sales_workbook(), use_claude=True)
    assert claude.status_code == 422  # no Claude provider configured


async def test_claude_bootstrap_scans_prose_grounds_records_and_keeps_internal_files_local(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    SECTOR = "Northwind Energy is a client account in the energy sector."
    WORKS = "Riley Chen works for Northwind Energy as Chief Data Officer."
    prose = "\n".join(
        [
            "# Account notes",
            "Northwind Energy is a client account in the energy sector.",
            "Riley Chen works for Northwind Energy as Chief Data Officer.",
            "Northwind Energy relies on the Atlas platform for reporting.",
        ]
    )
    calls: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        system: str = payload["system"]
        content = json.loads(payload["messages"][0]["content"])
        if "design the knowledge-graph schema" in system:
            calls.append("scan")
            result: dict[str, Any] = {
                "node_types": [
                    {
                        "label": "Client",
                        "is_person": False,
                        "description": "A customer organization",
                        "properties": [
                            {"label": "Sector", "datatype": "short_text", "options": []}
                        ],
                        "quote": "Northwind Energy is a client account in the energy sector.",
                    },
                    {
                        "label": "Account",
                        "is_person": False,
                        "description": "",
                        "properties": [],
                        "quote": "Northwind Energy is a client account in the energy sector.",
                    },
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [
                            {"label": "Job title", "datatype": "short_text", "options": []}
                        ],
                        "quote": "Riley Chen works for Northwind Energy as Chief Data Officer.",
                    },
                    {
                        "label": "Invented",
                        "is_person": False,
                        "description": "",
                        "properties": [],
                        "quote": "Not in the text.",
                    },
                ],
                "relationship_types": [
                    {
                        "label": "Works for",
                        "forward_label": "works for",
                        "inverse_label": "employs",
                        "source_type": "Person",
                        "target_type": "Client",
                        "symmetric": False,
                        "quote": "Riley Chen works for Northwind Energy as Chief Data Officer.",
                    }
                ],
                "groups": [],
            }
        elif "You review schema proposals" in system:
            calls.append("consolidate")
            assert "document" not in json.dumps(content)
            result = {"merges": [{"kind": "node_type", "label": "Client", "into": "Account"}]}
        elif "already_found" in content:
            # The second reading gets what the first one kept and adds only what it missed.
            calls.append("extract again")
            found = content["already_found"]
            assert {r["name"] for r in found["records"]} == {"Northwind Energy", "Riley Chen"}
            assert found["links"] == [
                {"source": "Riley Chen", "relationship": "works for", "target": "Northwind Energy"}
            ]
            result = {"records": [], "links": [], "client_entries": []}
        else:
            calls.append("extract")
            assert {t["label"] for t in content["schema"]["node_types"]} == {"Account", "Person"}
            result = {
                "records": [
                    {
                        "name": "Northwind Energy",
                        "type": "Account",
                        "aliases": [],
                        "description": "",
                        "values": [
                            {
                                "property": "Sector",
                                "value": "energy",
                                "quote": SECTOR,
                            }
                        ],
                        "groups": [],
                        "quote": "Northwind Energy is a client account in the energy sector.",
                    },
                    {
                        "name": "Riley Chen",
                        "type": "Person",
                        "aliases": [],
                        "description": "",
                        "values": [
                            {
                                "property": "Job title",
                                "value": "Chief Data Officer",
                                "quote": WORKS,
                            },
                            {
                                "property": "Job title",
                                "value": "CEO",
                                "quote": "Riley Chen is the CEO.",
                            },
                        ],
                        "groups": [],
                        "quote": "Riley Chen works for Northwind Energy as Chief Data Officer.",
                    },
                    {
                        "name": "Ghost",
                        "type": "Person",
                        "aliases": [],
                        "description": "",
                        "values": [],
                        "groups": [],
                        "quote": "Ghost is here.",
                    },
                ],
                "links": [
                    {
                        "source": "Riley Chen",
                        "relationship": "works for",
                        "target": "Northwind Energy",
                        "quote": "Riley Chen works for Northwind Energy as Chief Data Officer.",
                        "context_quote": None,
                    },
                    {
                        "source": "Northwind Energy",
                        "relationship": "relies on",
                        "target": "Atlas",
                        "quote": "Northwind Energy relies on the Atlas platform for reporting.",
                        "context_quote": None,
                    },
                ],
            }
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (
            await _start(client, root, admin, prose.encode(), "notes.md", use_claude=True)
        ).json()
        assert run["phase"] == "scanning" and run["sections"] == 1
        run = (
            await client.post(
                f"{root}/bootstrap/{run['id']}/advance",
                headers=admin.headers,
                json={"version": run["version"]},
            )
        ).json()
        assert calls == ["scan", "consolidate"]
        # The file is read for records straight away, against the proposed schema.
        assert run["phase"] == "extracting"
        labels = {n["label"] for n in run["proposal"]["node_types"]}
        assert labels == {"Account", "Person"}  # Client merged, Invented had no quote
        power_interest = {
            n["label"]: n["has_power_interest"] for n in run["proposal"]["node_types"]
        }
        assert power_interest == {"Account": False, "Person": True}  # people only
        works = run["proposal"]["relationship_types"][0]
        assert works["source_refs"] == ["person"] and works["target_refs"] == ["account"]
        assert any("no verifiable quote" in note for note in run["proposal"]["notes"])
        run = (
            await client.post(
                f"{root}/bootstrap/{run['id']}/advance",
                headers=admin.headers,
                json={"version": run["version"]},
            )
        ).json()
        assert calls[-2:] == ["extract", "extract again"] and run["phase"] == "schema_review"
        # Nothing is written before Create graph.
        assert await _own_types(client, root, admin) == []
        assert "Left out 3 candidates" in run["review"][0]  # ghost, ungrounded value, unknown type
        assert {r["name"]: r["status"] for r in run["records"]} == {
            "Riley Chen": "new",
            "Northwind Energy": "new",
        }
        # The graph preview links records by their preview keys.
        keys = {r["name"]: r["key"] for r in run["records"]}
        assert run["links"] == [
            {
                "source_key": keys["Riley Chen"],
                "target_key": keys["Northwind Energy"],
                "label": "works for",
            }
        ]
        created = await client.post(
            f"{root}/bootstrap/{run['id']}/create",
            headers=admin.headers,
            json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
        )
        assert created.status_code == 200, created.text
        run = created.json()
        assert run["phase"] == "staging"
        assert run["created"] == {
            "records": 2,
            "links": 1,
            "client_entries": 0,
            "notes": 0,
            "tasks": 0,
        }
        applied_types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
        flags = {t["label"]: t["has_power_interest"] for t in applied_types}
        assert flags["Person"] is True and flags["Account"] is False
        items = await _import_items(client, root, admin, run)
        assert len(items["create_node"]) == 2 and len(items["create_relationship"]) == 1
        assert items["create_relationship"][0]["source_span"]["start"] == prose.index(
            "Riley Chen works"
        )
        person = next(i for i in items["create_node"] if i["node"]["display_name"] == "Riley Chen")
        assert list(person["node"]["properties"].values()) == [
            {"state": "value", "value": "Chief Data Officer"}
        ]


def test_archive_bombs_and_encoded_entities_are_rejected() -> None:
    bomb = io.BytesIO()
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", "<a>" + "x" * (21 * 1024 * 1024) + "</a>")
    with pytest.raises(ValidationFailed):
        parse("bomb.docx", bomb.getvalue())
    utf16 = '<?xml version="1.0" encoding="UTF-16"?><!DOCTYPE d [<!ENTITY a "a">]><d>&a;</d>'
    with pytest.raises(ValidationFailed):
        parse("bad.docx", _zip_bytes({"word/document.xml": utf16.encode("utf-16")}))


def _zip_bytes(files: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return out.getvalue()


def test_model_aliases_ask_instead_of_merging() -> None:
    span = Span(start=0, end=1, quote="x")
    records = [
        RecordCandidate(
            name="Northwind Energy", type_ref="account", aliases=["Contoso Bank"], span=span
        ),
        RecordCandidate(name="Contoso Bank", type_ref="account", span=span),
    ]
    existing = ExistingNode(uuid4(), 1, "account", "Fabrikam Retail", (), (), frozenset())
    injected = RecordCandidate(
        name="Tailspin Air", type_ref="account", aliases=["Fabrikam Retail"], span=span
    )
    result = resolve([*records, injected], [existing], {"account": "account"}, {})
    assert len(result.clusters) == 3  # nothing merged through a model alias
    assert all(c.existing is None for c in result.clusters.values())
    assert {frozenset((q.name, q.other_name)) for q in result.questions} == {
        frozenset(("Northwind Energy", "Contoso Bank")),
        frozenset(("Tailspin Air", "Fabrikam Retail")),
    }
    assert len(result.blocked) == 3


async def test_schema_apply_is_single_use_and_writes_need_the_current_role(
    client: httpx.AsyncClient,
) -> None:
    root, admin = await _workspace(client)
    run = (await _start(client, root, admin, sales_workbook())).json()
    body = {"version": run["version"], "fingerprint": run["proposal_fingerprint"]}
    first = await client.post(
        f"{root}/bootstrap/{run['id']}/schema", headers=admin.headers, json=body
    )
    assert first.status_code == 200, first.text
    again = await client.post(
        f"{root}/bootstrap/{run['id']}/schema", headers=admin.headers, json=body
    )
    assert again.status_code == 409  # a double submit never creates the types twice
    types = (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    assert sorted(t["key"] for t in types) == [
        "account",
        "contact",
        "event",
        "milestone",
        "opportunity",
        "person",  # built in
    ]

    editor = await _member(client, root, admin, "editor")
    big = "Name,Team,Notes\n" + "".join(f"Person {i},Data,{'n' * 900}\n" for i in range(600))
    assert len(big) > 512 * 1024
    started = await _start(client, root, editor, big.encode(), "people.csv")
    assert started.status_code == 200, started.text  # larger than the 256 KB default body limit
    mine = started.json()
    demoted = await client.patch(
        f"{root}/members/{editor.user_id}", headers=admin.headers, json={"role": "viewer"}
    )
    assert demoted.status_code == 200, demoted.text
    for path, payload in (
        ("decisions", {"version": mine["version"], "decisions": {}}),
        ("stage", {"version": mine["version"]}),
        ("advance", {"version": mine["version"]}),
    ):
        refused = await client.post(
            f"{root}/bootstrap/{mine['id']}/{path}", headers=editor.headers, json=payload
        )
        assert refused.status_code == 403, (path, refused.text)
    assert (
        await client.delete(f"{root}/bootstrap/{mine['id']}", headers=editor.headers)
    ).status_code == 403


def test_people_labels_get_power_interest_and_things_do_not() -> None:
    from octopus.modules.bootstrap.values import is_people_label

    people = ("Person", "People", "Client contact", "Contractors", "Team member", "Stakeholder")
    for label in people:
        assert is_people_label(label), label
    for label in ("Project", "Organization", "Team", "Opportunity", "System", "Contact center"):
        assert not is_people_label(label), label


async def test_claude_import_stages_grounded_client_entries_for_review(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    RULES = "All client meetings go through Alice Martin."
    prose = "\n".join(["# Engagement", "Alice Martin is the sponsor at Acme.", RULES])
    existing = await client.post(
        f"{root}/client-entries",
        headers=admin.headers,
        json={"title": "Goals and priorities", "body": "Written by hand."},
    )
    assert existing.status_code == 201, existing.text

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        system: str = payload["system"]
        if "already_found" in json.loads(payload["messages"][0]["content"]):
            result: dict[str, Any] = {"records": [], "links": [], "client_entries": []}
        elif "design the knowledge-graph schema" in system:
            result = {
                "node_types": [
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [],
                        "quote": "Alice Martin is the sponsor at Acme.",
                    }
                ],
                "relationship_types": [],
                "groups": [],
            }
        else:
            result = {
                "records": [],
                "links": [],
                "client_entries": [
                    {
                        "title": "Rules of engagement",
                        "text": "Client meetings go through Alice Martin.",
                        "claim_type": "fact",
                        "quote": RULES,
                    },
                    # Filed under a section the team already wrote: not proposed again.
                    {
                        "title": "Sponsor priorities",
                        "text": "Alice Martin sponsors the work.",
                        "claim_type": "observation",
                        "quote": "Alice Martin is the sponsor at Acme.",
                    },
                    # No such line in the document: left out.
                    {
                        "title": "Budget",
                        "text": "The budget is approved.",
                        "claim_type": "fact",
                        "quote": "The budget is approved.",
                    },
                ],
            }
        # Current models answer with a thinking block before the structured text.
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [
                    {"type": "thinking", "thinking": "", "signature": "sig"},
                    {"type": "text", "text": json.dumps(result)},
                ],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (
            await _start(client, root, admin, prose.encode(), "brief.md", use_claude=True)
        ).json()

        async def review(run: dict[str, Any]) -> dict[str, Any]:
            # The Client tab previews what Claude found, before anything is written.
            # Points are grouped into the Client tab's few sections.
            assert [(e["title"], e["quote"]) for e in run["client_entries"]] == [
                ("Goals and priorities", "Alice Martin is the sponsor at Acme."),
                ("Ways of working", RULES),
            ]
            before = (await client.get(f"{root}/client-entries", headers=admin.cookies)).json()
            assert [e["title"] for e in before] == ["Goals and priorities"]  # not written yet
            return run

        run = await _read_and_create(client, root, admin, run, review=review)
    entries = (await _import_items(client, root, admin, run))["create_client_entry"]
    assert [(e["title"], e["claim_type"]) for e in entries] == [("Ways of working", "fact")]
    assert entries[0]["source_span"]["quote"] == RULES
    assert entries[0]["body"] == ("- Client meetings go through Alice Martin.")
    after = (await client.get(f"{root}/client-entries", headers=admin.cookies)).json()
    assert [(e["title"], e["claim_type"]) for e in after] == [
        ("Goals and priorities", "observation"),
        ("Ways of working", "fact"),
    ]


def test_pdf_text_keeps_sentences_on_one_line_and_names_on_their_own() -> None:
    from octopus.modules.bootstrap.ingest import unwrap_lines

    raw = (
        "Alice Martin leads the data\nplatform team at Acme.\nBob Lee\nHead of Sales,\nEMEA\n\nNext"
    )
    assert unwrap_lines(raw).split("\n") == [
        "Alice Martin leads the data platform team at Acme.",
        "Bob Lee",
        "Head of Sales, EMEA",
        "",
        "Next",
    ]


def test_a_quote_spanning_lines_keeps_the_line_that_supports_it() -> None:
    from octopus.modules.bootstrap.schema import locate

    section = "Who is who\nBob Lee\nHead of Sales\nAlice Martin\nSponsor"
    span = locate(section, 100, "Alice Martin\nSponsor", lambda line: "Alice" in line)
    assert span is not None and span.quote == "Alice Martin"
    assert span.start == 100 + section.index("Alice Martin")
    longest = locate(section, 0, "Bob Lee\nHead of Sales")
    assert longest is not None and longest.quote == "Head of Sales"
    # The whole passage must appear in the document exactly.
    assert locate(section, 0, "Bob Lee\nSponsor") is None


async def test_scan_with_a_quote_spanning_lines_no_longer_fails_the_section() -> None:
    # Regression: PDF quotes with line breaks failed validation and rejected the whole answer.
    from octopus.modules.bootstrap.provider import SchemaScan

    scan = SchemaScan.model_validate(
        {
            "node_types": [
                {
                    "label": "Person",
                    "is_person": True,
                    "description": "",
                    "properties": [],
                    "quote": "Alice Martin\nSponsor",
                }
            ],
            "relationship_types": [],
            "groups": [],
        }
    )
    assert scan.node_types[0].quote == "Alice Martin\nSponsor"


def test_a_second_reading_adds_only_what_the_first_missed() -> None:
    from octopus.modules.bootstrap.models import (
        ClientEntryCandidate,
        Extraction,
        LinkCandidate,
        RecordCandidate,
        Span,
    )
    from octopus.modules.bootstrap.service import _merge_extractions

    span = Span(start=0, end=5, quote="Alice")

    def record(name: str) -> RecordCandidate:
        return RecordCandidate(name=name, type_ref="person", span=span)

    def link(source: str, target: str) -> LinkCandidate:
        return LinkCandidate(source=source, relationship_ref="works_for", target=target, span=span)

    def entry(title: str) -> ClientEntryCandidate:
        return ClientEntryCandidate(title=title, text="x", claim_type="fact", span=span)

    first = Extraction(
        records=[record("Alice Martin")],
        links=[link("Alice Martin", "Acme")],
        client_entries=[entry("Rules of engagement")],
        excluded=1,
    )
    second = Extraction(
        records=[record("alice martin"), record("Bob Lee")],
        links=[link("Alice Martin", "Acme"), link("Bob Lee", "Acme")],
        client_entries=[entry("Rules of Engagement"), entry("Sponsor priorities")],
        excluded=2,
    )
    merged = _merge_extractions(first, second)
    assert [r.name for r in merged.records] == ["Alice Martin", "Bob Lee"]
    assert [(li.source, li.target) for li in merged.links] == [
        ("Alice Martin", "Acme"),
        ("Bob Lee", "Acme"),
    ]
    assert [e.title for e in merged.client_entries] == ["Rules of engagement", "Sponsor priorities"]
    assert merged.excluded == 3


async def test_import_instructions_guide_claude_and_stage_events_and_notes(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    GUIDE = "Every worker is a Person. Show the job title under the name."
    WHO = "Alice Martin, Head of Data, prefers short written updates."
    VISIT = "Kickoff workshop with Alice Martin on 4 January 2027."
    REVIEW = "A steering review with Alice Martin is planned for the spring."
    prose = "\n".join(["# Who is who", WHO, VISIT, REVIEW])
    seen: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        system: str = payload["system"]
        content = json.loads(payload["messages"][0]["content"])
        # The user's instructions go with every Claude call of the import.
        assert content.get("instructions") == GUIDE
        if "design the knowledge-graph schema" in system:
            seen.append("scan")
            result: dict[str, Any] = {
                "node_types": [
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [
                            {"label": "Job title", "datatype": "short_text", "options": []}
                        ],
                        "kind": "record",
                        "has_notes": True,
                        "subtitle_property": "Job title",
                        "icon": "user-cog",
                        "quote": WHO,
                    },
                    {
                        "label": "Workshop",
                        "is_person": False,
                        "description": "",
                        "properties": [],
                        "kind": "event",
                        "has_notes": False,
                        "subtitle_property": None,
                        # Built-in kinds keep their own icon whatever Claude picks.
                        "icon": "rocket",
                        "quote": VISIT,
                    },
                ],
                "relationship_types": [],
                "groups": [],
            }
        elif "You review schema proposals" in system:
            seen.append("consolidate")
            result = {"merges": []}
        elif "already_found" in content:
            seen.append("extract again")
            result = {"records": [], "links": [], "client_entries": []}
        else:
            seen.append("extract")
            kinds = {t["label"]: t["kind"] for t in content["schema"]["node_types"]}
            assert kinds == {"Person": "record", "Event": "event"}
            result = {
                "records": [
                    {
                        "name": "Alice Martin",
                        "type": "Person",
                        "aliases": [],
                        "description": "",
                        "values": [
                            {"property": "Job title", "value": "Head of Data", "quote": WHO}
                        ],
                        "groups": [],
                        "notes": [
                            {
                                "text": "Prefers short written updates.",
                                "claim_type": "observation",
                                "personal": False,
                                "quote": WHO,
                            },
                            # Not in the document: left out.
                            {
                                "text": "Likes golf.",
                                "claim_type": "observation",
                                "personal": True,
                                "quote": "Alice likes golf.",
                            },
                        ],
                        "quote": WHO,
                    },
                    {
                        "name": "Kickoff workshop",
                        "type": "Event",
                        "aliases": [],
                        "description": "",
                        "values": [],
                        "groups": [],
                        "date": "2027-01-04",
                        "date_quote": VISIT,
                        "status": "planned",
                        "channel": "workshop",  # mapped to the workspace's list, any case
                        "notes": [],
                        "quote": VISIT,
                    },
                    # The document gives no day: an event can't exist without a date, so a task
                    # asks for it rather than a record refused when the change set is applied.
                    {
                        "name": "Steering review",
                        "type": "Event",
                        "aliases": [],
                        "description": "",
                        "values": [],
                        "groups": [],
                        "date": "2027-04-01",
                        "date_quote": REVIEW,
                        "status": "planned",
                        "notes": [],
                        "quote": REVIEW,
                    },
                ],
                "links": [],
                "client_entries": [],
            }
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (
            await _start(
                client,
                root,
                admin,
                prose.encode(),
                "who.md",
                use_claude=True,
                instructions=GUIDE,
            )
        ).json()
        assert run["instructions"] == GUIDE

        async def review(run: dict[str, Any]) -> dict[str, Any]:
            kinds = {
                n["label"]: (n["is_event"], n["has_notes"], n["subtitle_ref"])
                for n in run["proposal"]["node_types"]
            }
            assert kinds == {
                "Person": (False, True, "job_title"),
                "Event": (True, False, None),
            }
            icons = {n["label"]: n["icon"] for n in run["proposal"]["node_types"]}
            assert icons == {"Person": "user-cog", "Event": "calendar"}
            # Types and records are reviewed together, before anything is written.
            assert {r["name"] for r in run["records"]} == {
                "Alice Martin",
                "Kickoff workshop",
                "Steering review",
            }
            assert [p["name"] for p in run["people"]] == ["Alice Martin"]
            assert run["tasks"] == ["Add the event Steering review with its date (not in who.md)"]
            # The administrator can change Claude's pick before creating; only curated keys.
            proposal = run["proposal"]
            for node in proposal["node_types"]:
                if node["label"] == "Person":
                    node["icon"] = "not-an-icon"
            bad = await client.put(
                f"{root}/bootstrap/{run['id']}/proposal",
                headers=admin.headers,
                json={"version": run["version"], "proposal": proposal},
            )
            assert bad.status_code == 422, bad.text
            for node in proposal["node_types"]:
                if node["label"] == "Person":
                    node["icon"] = "user"
            edited = await client.put(
                f"{root}/bootstrap/{run['id']}/proposal",
                headers=admin.headers,
                json={"version": run["version"], "proposal": proposal},
            )
            assert edited.status_code == 200, edited.text
            return edited.json()

        run = await _read_and_create(client, root, admin, run, review=review, me="new")
        assert seen == ["scan", "consolidate", "extract", "extract again"]
    types = {
        t["label"]: t
        for t in (await client.get(f"{root}/node-types", headers=admin.cookies)).json()
    }
    # The proposed Person maps onto the built-in Person type, and its Job title onto the
    # built-in Title (no second field), still the attribute shown under the name.
    person = types["Person"]
    assert person["is_person"] is True and person["key"] == "person"
    assert [t["label"] for t in types.values()].count("Person") == 1
    title = next(p for p in person["properties"] if p["key"] == "title")
    assert not any(p["label"] == "Job title" for p in person["properties"])
    assert person["has_notes"] is True
    assert person["secondary_display_property_id"] == title["id"]
    assert person["icon"] == "user" and types["Event"]["icon"] == "calendar"
    assert types["Event"]["is_event"] is True
    # Everything is applied in one go; nothing waits in a change set.
    by_action = await _import_items(client, root, admin, run)
    workshop = next(
        i for i in by_action["create_node"] if i["node"]["display_name"] == "Kickoff workshop"
    )
    assert workshop["node"]["starts_on"] == "2027-01-04"
    alice = next(i for i in by_action["create_node"] if i["node"]["display_name"] == "Alice Martin")
    assert alice["node"]["properties"]["title"]["value"] == "Head of Data"
    assert workshop["node"]["event_status"] == "planned"
    channels = (await client.get(f"{root}/event-channels", headers=admin.cookies)).json()
    workshop_channel = next(c["id"] for c in channels if c["name"] == "Workshop")
    assert workshop["node"]["event_channel_id"] == workshop_channel
    assert "Steering review" not in {i["node"]["display_name"] for i in by_action["create_node"]}
    [note] = by_action["create_note"]
    assert note["claim_type"] == "observation" and note["personal"] is False
    # The text people read is the note only; the quote stays on the change set item.
    assert note["body"] == "Prefers short written updates."
    assert note["source_span"]["quote"]
    # The undated event is a task for the importer, who was added as a person in the team group.
    workspace = (await client.get(root, headers=admin.cookies)).json()
    me = workspace["self_node"]
    assert me is not None
    tasks = {
        t["title"]: t for t in (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    }
    undated = tasks["Add the event Steering review with its date (not in who.md)"]
    assert undated["assignee_name"] == me["display_name"]
    assert run["created"]["tasks"] >= 1 and run["created"]["records"] >= 2
    assert (await client.get(f"{root}/change-sets", headers=admin.cookies)).json()
    drafts = [
        c
        for c in (await client.get(f"{root}/change-sets", headers=admin.cookies)).json()
        if c["status"] == "draft"
    ]
    assert drafts == []


async def test_import_instructions_are_bounded_and_only_kept_for_claude(
    client: httpx.AsyncClient,
) -> None:
    root, admin = await _workspace(client)
    data = b"# Notes\nAlice Martin works at Acme."
    too_long = await _start(client, root, admin, data, "a.md", instructions="x" * 8001)
    assert too_long.status_code == 422
    local = await _start(client, root, admin, data, "a.md", instructions="Model people.")
    assert local.status_code == 200, local.text
    assert local.json()["instructions"] == ""  # local imports do not use Claude


def test_an_event_date_must_be_stated_in_its_quoted_line() -> None:
    from octopus.modules.bootstrap.models import NodeTypeProposal
    from octopus.modules.bootstrap.provider import ExtractedRecord
    from octopus.modules.bootstrap.service import _record_date

    section = "Kickoff workshop on 4 January 2027.\nReview in spring."
    event = NodeTypeProposal(ref="workshop", label="Workshop", is_event=True)

    def record(day: str, quote: str) -> ExtractedRecord:
        return ExtractedRecord.model_validate(
            {
                "name": "Kickoff workshop",
                "type": "Workshop",
                "aliases": [],
                "description": "",
                "values": [],
                "groups": [],
                "date": day,
                "date_quote": quote,
                "quote": quote,
            }
        )

    assert str(_record_date(section, 0, record("2027-01-04", section.split("\n")[0]), event)) == (
        "2027-01-04"
    )
    assert _record_date(section, 0, record("2027-01-09", section.split("\n")[0]), event) is None
    assert _record_date(section, 0, record("2027-04-01", "Review in spring."), event) is None
    person = NodeTypeProposal(ref="person", label="Person")
    assert _record_date(section, 0, record("2027-01-04", section.split("\n")[0]), person) is None


def test_a_date_needs_its_day_and_month_in_the_line() -> None:
    from datetime import date

    from octopus.modules.bootstrap.service import _states_date

    day = date(2027, 1, 4)
    for line in (
        "Kickoff on 4 January 2027.",
        "Kickoff on 4th Jan 2027.",
        "Kickoff on January 4, 2027.",
        "Atelier le 4 janvier 2027.",
        "Kickoff: 2027-01-04.",
        "Kickoff: 04/01/2027.",
    ):
        assert _states_date(line, day), line
    for line in (
        "Q1 2027 budget of 4 FTE.",
        "Kickoff on 4 March 2027.",
        "Kickoff on 14 January 2027.",
        "Kickoff on 4 January 2026.",
    ):
        assert not _states_date(line, day), line


def test_status_and_notes_follow_the_type() -> None:
    from octopus.modules.bootstrap.models import Extraction, NodeTypeProposal
    from octopus.modules.bootstrap.provider import ExtractedRecord
    from octopus.modules.bootstrap.service import _record_notes, _record_status

    section = "Alice Martin prefers short updates."
    record = ExtractedRecord.model_validate(
        {
            "name": "Alice Martin",
            "type": "Person",
            "aliases": [],
            "description": "",
            "values": [],
            "groups": [],
            "status": "achieved",
            "notes": [
                {
                    "text": "Prefers short updates.",
                    "claim_type": "observation",
                    "personal": False,
                    "quote": section,
                }
            ],
            "quote": section,
        }
    )
    event = NodeTypeProposal(ref="event", label="Event", is_event=True)
    milestone = NodeTypeProposal(ref="milestone", label="Milestone", is_milestone=True)
    assert _record_status(record, event) is None  # achieved is a milestone status
    assert _record_status(record, milestone) == "achieved"
    out = Extraction()
    without = NodeTypeProposal(ref="person", label="Person")
    assert _record_notes(section, 0, record, without, out) == [] and out.excluded == 1
    with_notes = NodeTypeProposal(ref="person", label="Person", has_notes=True)
    assert [n.text for n in _record_notes(section, 0, record, with_notes, out)] == [
        "Prefers short updates."
    ]


async def test_a_repeated_import_step_returns_the_run_instead_of_an_error(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    # Regression: the browser sent each "read next section" twice (React strict mode), and
    # the second request's 409 stopped the import with "This changed while you were working".
    root, admin = await _workspace(client)
    prose = "\n".join(["# Notes", "Alice Martin is the sponsor at Acme."])
    calls: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        system: str = json.loads(request.content)["system"]
        calls.append(system[:20])
        if "design the knowledge-graph schema" in system:
            result: dict[str, Any] = {"node_types": [], "relationship_types": [], "groups": []}
        else:
            result = {"merges": []}
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (
            await _start(client, root, admin, prose.encode(), "notes.md", use_claude=True)
        ).json()
        step = {"version": run["version"]}
        first = await client.post(
            f"{root}/bootstrap/{run['id']}/advance", headers=admin.headers, json=step
        )
        assert first.status_code == 200, first.text
        made = len(calls)
        again = await client.post(
            f"{root}/bootstrap/{run['id']}/advance", headers=admin.headers, json=step
        )
    assert again.status_code == 200, again.text
    assert again.json()["version"] == first.json()["version"]
    assert again.json()["phase"] == first.json()["phase"]
    assert len(calls) == made  # the repeat did not call Claude again


def test_events_milestones_and_opportunities_use_one_built_in_type_each() -> None:
    from octopus.modules.bootstrap.models import NodeTypeProposal, SchemaProposal
    from octopus.modules.bootstrap.provider import SchemaScan
    from octopus.modules.bootstrap.schema import add_scan, check, reconcile
    from octopus.modules.ontology.schemas import NodeTypeOut

    section = "Kickoff workshop on 4 January.\nPilot live by March.\nRenewal deal under discussion."

    def scanned(label: str, kind: str, quote: str) -> dict[str, Any]:
        return {
            "label": label,
            "is_person": False,
            "description": "",
            "properties": [],
            "kind": kind,
            "has_notes": False,
            "subtitle_property": None,
            "quote": quote,
        }

    scan = SchemaScan.model_validate(
        {
            "node_types": [
                scanned("Workshop", "event", "Kickoff workshop on 4 January."),
                scanned("Meeting", "event", "Kickoff workshop on 4 January."),
                scanned("Goal", "milestone", "Pilot live by March."),
                scanned("Deal", "record", "Renewal deal under discussion."),
                scanned("Meeting note", "record", "Kickoff workshop on 4 January."),
            ],
            "relationship_types": [
                {
                    "label": "Involves",
                    "forward_label": "involves",
                    "inverse_label": "involved in",
                    "symmetric": False,
                    "source_type": "Workshop",
                    "target_type": "Deal",
                    "quote": "Kickoff workshop on 4 January.",
                },
                {
                    "label": "About",
                    "forward_label": "about",
                    "inverse_label": "has note",
                    "symmetric": False,
                    "source_type": "Meeting note",
                    "target_type": "Deal",
                    "quote": "Kickoff workshop on 4 January.",
                },
            ],
            "groups": [],
        }
    )
    proposal = SchemaProposal()
    assert add_scan(proposal, scan, 0, section) == 0
    kinds = {n.label: (n.ref, n.is_event, n.is_milestone) for n in proposal.node_types}
    # One type per built-in kind; no Workshop, Meeting, Goal, Deal or note type.
    assert kinds == {
        "Event": ("event", True, False),
        "Milestone": ("milestone", False, True),
        "Opportunity": ("opportunity", False, False),
    }
    [rel] = proposal.relationship_types
    assert (rel.source_refs, rel.target_refs) == (["event"], ["opportunity"])
    assert check(proposal) == []

    # A workspace that already has an event type keeps it, whatever its label.
    existing = NodeTypeOut.model_construct(
        id=uuid4(),
        key="occasion",
        label="Occasion",
        is_event=True,
        is_milestone=False,
        properties=[],
    )
    reconcile(proposal, [existing], [], [])
    event = next(n for n in proposal.node_types if n.ref == "event")
    assert event.existing_key == "occasion"

    # A reviewer cannot turn a second new type into an event type.
    proposal.node_types.append(NodeTypeProposal(ref="visit", label="Visit", is_event=True))
    proposal.node_types[0].existing_key = None
    assert "Keep one event type: Octopus files every event under it." in check(proposal)


async def test_a_failed_second_reading_keeps_the_first_reading(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    # Regression: the second reading of a dense section ran past the step's time limit and the
    # whole section failed. Now it is a bonus: the section keeps what the first reading found.
    root, admin = await _workspace(client)
    WHO = "Alice Martin, Head of Data at Acme."
    prose = "\n".join(["# Who is who", WHO])

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        system: str = payload["system"]
        content = json.loads(payload["messages"][0]["content"])
        if "already_found" in content:
            return httpx.Response(529, json={"type": "error"})  # Claude overloaded
        if "design the knowledge-graph schema" in system:
            result: dict[str, Any] = {
                "node_types": [
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [],
                        "quote": WHO,
                    }
                ],
                "relationship_types": [],
                "groups": [],
            }
        elif "You review schema proposals" in system:
            result = {"merges": []}
        else:
            result = {
                "records": [
                    {
                        "name": "Alice Martin",
                        "type": "Person",
                        "aliases": [],
                        "description": "",
                        "values": [],
                        "groups": [],
                        "quote": WHO,
                    }
                ],
                "links": [],
                "client_entries": [],
            }
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (await _start(client, root, admin, prose.encode(), "who.md", use_claude=True)).json()
        run = await _read_and_create(client, root, admin, run)
    assert run["phase"] == "staging"
    assert run["created"]["records"] == 1


def test_types_without_a_claude_icon_get_one_from_their_name() -> None:
    from octopus.modules.bootstrap.icons import suggest_icons
    from octopus.modules.bootstrap.models import NodeTypeProposal, SchemaProposal

    names = {
        "Client contact": "user",
        "Project team": "users",
        "Ministry": "landmark",
        "Company": "building-2",
        "Data platform": "server",
        "Policies": "scale",
        "Approval": None,  # nothing fits: no icon rather than a wrong one
    }
    proposal = SchemaProposal(
        node_types=[NodeTypeProposal(ref=n.lower().replace(" ", "_"), label=n) for n in names]
        + [
            NodeTypeProposal(ref="vendor", label="Vendor", icon="cloud"),  # Claude's pick stays
            NodeTypeProposal(ref="event", label="Event", is_event=True, icon="rocket"),
            NodeTypeProposal(ref="opportunity", label="Opportunity"),
        ]
    )
    suggest_icons(proposal)
    icons = {n.label: n.icon for n in proposal.node_types}
    assert icons == names | {"Vendor": "cloud", "Event": "calendar", "Opportunity": "target"}


async def test_create_graph_turns_missing_data_into_tasks_for_the_importer(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    # An existing Person type whose LinkedIn field is required: the file doesn't give it.
    person = (
        await client.post(
            f"{root}/node-types",
            headers=admin.headers,
            json={"label": "Person", "has_power_interest": True},
        )
    ).json()
    required = await client.post(
        f"{root}/node-types/{person['id']}/properties",
        headers=admin.headers,
        json={"label": "LinkedIn", "datatype": "short_text", "required_for_complete": True},
    )
    assert required.status_code == 201, required.text
    ALICE = "Alice Martin leads data at Acme."
    ALICIA = "A. Martin joined the steering group."
    prose = "\n".join(["# Who is who", ALICE, ALICIA])

    def record(name: str, quote: str) -> dict[str, Any]:
        return {
            "name": name,
            "type": "Person",
            "aliases": [],
            "description": "",
            "values": [],
            "groups": [],
            "quote": quote,
        }

    def respond(request: httpx.Request) -> httpx.Response:
        system: str = json.loads(request.content)["system"]
        result: dict[str, Any]
        if "design the knowledge-graph schema" in system:
            result = {
                "node_types": [
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [],
                        "quote": ALICE,
                    }
                ],
                "relationship_types": [],
                "groups": [],
            }
        elif "You review schema proposals" in system:
            result = {"merges": []}
        else:
            result = {
                "records": [record("Alice Martin", ALICE), record("A. Martin", ALICIA)],
                "links": [],
                "client_entries": [],
            }
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (await _start(client, root, admin, prose.encode(), "who.md", use_claude=True)).json()
        while run["phase"] in ("scanning", "extracting"):
            run = (
                await client.post(
                    f"{root}/bootstrap/{run['id']}/advance",
                    headers=admin.headers,
                    json={"version": run["version"]},
                )
            ).json()
    assert run["phase"] == "schema_review"
    assert sorted(run["tasks"]) == [
        "Check whether A. Martin and Alice Martin are the same person",
        "Complete A. Martin: add LinkedIn",
        "Complete Alice Martin: add LinkedIn",
    ]
    alice = next(p for p in run["people"] if p["name"] == "Alice Martin")
    body = {"version": run["version"], "fingerprint": run["proposal_fingerprint"]}
    # Viewers can't create, and another workspace's import doesn't exist.
    viewer = await _member(client, root, admin, "viewer")
    refused = await client.post(
        f"{root}/bootstrap/{run['id']}/create", headers=viewer.headers, json=body
    )
    assert refused.status_code == 403
    outsider = await create_test_session("bootstrap-create-outsider@synthetic.test")
    other = f"/api/v1/workspaces/{await create_ws(client, outsider)}"
    foreign = await client.post(
        f"{other}/bootstrap/{run['id']}/create", headers=outsider.headers, json=body
    )
    assert foreign.status_code == 404
    unknown_me = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={**body, "me": "not-a-record"},
    )
    assert unknown_me.status_code == 422
    created = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={**body, "me": alice["key"]},
    )
    assert created.status_code == 200, created.text
    # The importer picked themself from the file: every task is theirs.
    workspace = (await client.get(root, headers=admin.cookies)).json()
    assert workspace["self_node"]["display_name"] == "Alice Martin"
    tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    assert sorted(t["title"] for t in tasks) == [
        "Check whether A. Martin and Alice Martin are the same person",
        "Complete A. Martin: add LinkedIn",
        "Complete Alice Martin: add LinkedIn",
    ]
    assert {t["assignee_name"] for t in tasks} == {"Alice Martin"}
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    assert sorted(n["display_name"] for n in nodes) == ["A. Martin", "Alice Martin"]
    # The tasks are actionable: both records of the question, the missing property keys.
    by_title = {t["title"]: t for t in tasks}
    same = by_title["Check whether A. Martin and Alice Martin are the same person"]
    assert (same["kind"], same["related_node_name"], same["other_node_name"]) == (
        "same_records",
        "A. Martin",
        "Alice Martin",
    )
    complete = by_title["Complete A. Martin: add LinkedIn"]
    assert complete["kind"] == "missing_fields" and complete["related_node_name"] == "A. Martin"
    assert complete["missing_keys"] == [required.json()["key"]]
    # Creating again changes nothing.
    again = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={**body, "version": created.json()["version"]},
    )
    assert again.status_code == 200, again.text
    assert len((await client.get(f"{root}/tasks", headers=admin.cookies)).json()) == 3


async def test_a_possible_duplicate_of_an_existing_record_names_both_records(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    root, admin = await _workspace(client)
    person = (
        await client.post(
            f"{root}/node-types",
            headers=admin.headers,
            json={"label": "Person", "has_power_interest": True},
        )
    ).json()
    existing = await client.post(
        f"{root}/nodes",
        headers=admin.headers,
        json={"node_type_key": person["key"], "display_name": "A. Martin"},
    )
    assert existing.status_code == 201, existing.text
    ALICE = "Alice Martin leads data at Acme."

    def respond(request: httpx.Request) -> httpx.Response:
        system: str = json.loads(request.content)["system"]
        result: dict[str, Any]
        if "design the knowledge-graph schema" in system:
            result = {
                "node_types": [
                    {
                        "label": "Person",
                        "is_person": True,
                        "description": "",
                        "properties": [],
                        "quote": ALICE,
                    }
                ],
                "relationship_types": [],
                "groups": [],
            }
        elif "You review schema proposals" in system:
            result = {"merges": []}
        else:
            result = {
                "records": [
                    {
                        "name": "Alice Martin",
                        "type": "Person",
                        "aliases": [],
                        "description": "",
                        "values": [],
                        "groups": [],
                        "quote": ALICE,
                    }
                ],
                "links": [],
                "client_entries": [],
            }
        return httpx.Response(
            200,
            json={
                "stop_reason": "end_turn",
                "content": [{"type": "text", "text": json.dumps(result)}],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
        provider = AnthropicProvider(
            SecretStr("synthetic-test-key"), "claude-test", client=transport
        )
        app.state.llm_provider = PilotBudget(provider, bootstrap_extractor=provider)
        app.state.llm_mode = "anthropic"
        run = (await _start(client, root, admin, ALICE.encode(), "who.md", use_claude=True)).json()
        while run["phase"] in ("scanning", "extracting"):
            run = (
                await client.post(
                    f"{root}/bootstrap/{run['id']}/advance",
                    headers=admin.headers,
                    json={"version": run["version"]},
                )
            ).json()
    assert run["phase"] == "schema_review"
    created = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"]},
    )
    assert created.status_code == 200, created.text
    tasks = (await client.get(f"{root}/tasks", headers=admin.cookies)).json()
    (same,) = [t for t in tasks if t["kind"] == "same_records"]
    assert same["title"] == "Check whether Alice Martin and A. Martin are the same person"
    assert same["related_node_name"] == "Alice Martin"  # the file's new record
    assert same["other_node_id"] == existing.json()["id"]  # the record already in the graph


async def test_a_spreadsheet_is_created_in_one_step_too(client: httpx.AsyncClient) -> None:
    root, admin = await _workspace(client)
    run = (await _start(client, root, admin, sales_workbook())).json()
    assert run["phase"] == "schema_review" and run["method"] == "local"
    assert run["records"], "the review previews the spreadsheet's rows"
    created = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={"version": run["version"], "fingerprint": run["proposal_fingerprint"], "me": "new"},
    )
    assert created.status_code == 200, created.text
    run = created.json()
    assert run["phase"] == "staging"
    assert run["created"]["records"] >= 1
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    assert len(nodes) >= run["created"]["records"]
    drafts = [
        c
        for c in (await client.get(f"{root}/change-sets", headers=admin.cookies)).json()
        if c["status"] == "draft"
    ]
    assert drafts == []


async def test_create_graph_resumes_after_stopping_part_way(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from octopus.modules.bootstrap import create as create_module
    from octopus.platform.errors import VersionConflict

    root, admin = await _workspace(client)
    run = (await _start(client, root, admin, sales_workbook())).json()
    body = {"version": run["version"], "fingerprint": run["proposal_fingerprint"], "me": "new"}
    real_link_me = create_module._link_me  # pyright: ignore[reportPrivateUsage]
    calls = 0

    async def flaky(*args: Any) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:  # after every batch was applied, as when another member edits a type
            raise VersionConflict("The ontology changed while creating.")
        await real_link_me(*args)

    monkeypatch.setattr(create_module, "_link_me", flaky)
    stopped = await client.post(
        f"{root}/bootstrap/{run['id']}/create", headers=admin.headers, json=body
    )
    assert stopped.status_code == 409, stopped.text
    run = (await client.get(f"{root}/bootstrap/{run['id']}", headers=admin.cookies)).json()
    assert run["phase"] == "staging" and run["complete"] is False
    nodes_before = len((await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"])
    assert nodes_before > 0
    workspace = (await client.get(root, headers=admin.cookies)).json()
    assert workspace["self_node"] is None
    resumed = await client.post(
        f"{root}/bootstrap/{run['id']}/create",
        headers=admin.headers,
        json={**body, "version": run["version"]},
    )
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["complete"] is True
    # Nothing is created twice, and the importer is linked as they asked.
    nodes = (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"]
    assert len(nodes) == nodes_before + 1
    workspace = (await client.get(root, headers=admin.cookies)).json()
    assert workspace["self_node"] is not None


async def test_create_graph_is_for_the_importer_and_administrators_of_new_types(
    client: httpx.AsyncClient,
) -> None:
    root, admin = await _workspace(client)
    editor = await _member(client, root, admin, "editor")
    run = (await _start(client, root, editor, sales_workbook())).json()
    assert run["schema_changes"] > 0
    body = {"version": run["version"], "fingerprint": run["proposal_fingerprint"], "me": "new"}
    # Another member of the same workspace can't see or create someone else's import.
    other = await client.post(
        f"{root}/bootstrap/{run['id']}/create", headers=admin.headers, json=body
    )
    assert other.status_code == 404
    # An editor can't create a graph that adds types; nothing is written.
    refused = await client.post(
        f"{root}/bootstrap/{run['id']}/create", headers=editor.headers, json=body
    )
    assert refused.status_code == 403, refused.text
    assert await _own_types(client, root, admin) == []
    assert (await client.get(f"{root}/nodes", headers=admin.cookies)).json()["items"] == []
    after = (await client.get(f"{root}/bootstrap/{run['id']}", headers=editor.cookies)).json()
    assert after["phase"] == "schema_review"


def test_client_points_are_grouped_into_a_few_sections() -> None:
    from octopus.modules.bootstrap.models import ClientEntryCandidate
    from octopus.modules.bootstrap.plan import group_client_entries

    def point(title: str, text: str, claim: str = "fact") -> ClientEntryCandidate:
        return ClientEntryCandidate.model_validate(
            {
                "title": title,
                "text": text,
                "claim_type": claim,
                "span": {"start": 0, "end": 1, "quote": text},
            }
        )

    sections = group_client_entries(
        [
            point("Project goals", "Cut reporting time in half."),
            point("Background", "DGE runs the national data platform."),
            point("Rules of engagement", "Meetings go through the PMO."),
            point("Key risks", "Security clearance takes months.", "observation"),
            point("Sponsor priorities", "Data quality first.", "observation"),
            point("Project goals", "Cut reporting time in half."),  # the same point once
        ]
    )
    assert [(s.title, len(s.points)) for s in sections] == [
        ("Engagement overview", 1),
        ("Goals and priorities", 2),
        ("Ways of working", 1),
        ("Risks and constraints", 1),
    ]
    assert sections[1].claim_type == "observation"  # mixed points
    assert sections[1].text == "- Cut reporting time in half.\n- Data quality first."
