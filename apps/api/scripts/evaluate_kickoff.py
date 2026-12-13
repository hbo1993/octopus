"""Score the public kickoff flow on bundled synthetic briefs in a local workspace."""

import argparse
import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx
from evaluate_ai import SmokeError, _local_url, _node_map, _result, _sign_in

_FIXTURE = Path(__file__).resolve().parents[3] / "fixtures/synthetic/project-kickoff/smoke.json"
_BACKGROUND = "Appendix spacing. This line describes formatting only.\n" * 210


def _key(name: str) -> str:
    return " ".join(name.split()).casefold()


def _read_cases() -> list[dict[str, Any]]:
    fixture = json.loads(_FIXTURE.read_text(encoding="utf-8"))
    if fixture.get("synthetic") is not True:
        raise SmokeError("The evaluation must use bundled synthetic briefs.")
    return fixture["cases"]


def _exact_source(brief: str, source: dict[str, Any]) -> bool:
    start, end, quote = source["start"], source["end"], source["quote"]
    return 0 <= start < end <= len(brief) and bool(quote) and brief[start:end] == quote


def _edge(link: dict[str, Any], ontology: list[dict[str, Any]]) -> tuple[str, str, str, str]:
    source, label, target = (_key(link[key]) for key in ("source", "relationship", "target"))
    matches = [
        rel
        for rel in ontology
        if label in {_key(rel[key]) for key in ("key", "label", "forward_label", "inverse_label")}
    ]
    if len(matches) == 1:
        rel = matches[0]
        if label == _key(rel["inverse_label"]) and label not in {
            _key(rel[key]) for key in ("key", "label", "forward_label")
        }:
            source, target = target, source
        label = rel["key"]
    return source, label, target, link["status"]


def _score(
    case: dict[str, Any],
    plan: dict[str, Any],
    brief: str,
    nodes: dict[str, Any],
    entity_types: dict[str, str],
    relationship_types: list[dict[str, Any]],
    provider: str,
) -> list[str]:
    failures: list[str] = []
    entities = plan["entities"]
    links = plan["links"]
    ambiguous = {_key(name) for name in case.get("ambiguous", [])}
    observed_entities = [
        (
            _key(entity["name"]),
            entity_types.get(_key(entity["entity_type"]), _key(entity["entity_type"])),
            entity["status"],
        )
        for entity in entities
        if _key(entity["name"]) not in ambiguous
    ]
    expected_entities = {(_key(name), type_, status) for name, type_, status in case["entities"]}
    if (
        len(observed_entities) != len(expected_entities)
        or set(observed_entities) != expected_entities
    ):
        failures.append(
            f"entities differ. Expected {sorted(expected_entities)}, "
            f"got {sorted(observed_entities)}"
        )
    for name in sorted(ambiguous):
        matches = [entity for entity in entities if _key(entity["name"]) == name]
        if any(entity["status"] != "review" for entity in matches):
            failures.append(f"unsafe resolution of ambiguous name {name}")
        if provider == "fake" and not matches:
            failures.append(f"missing identity review for {name}")

    for mention, canonical in case.get("reuse", {}).items():
        if not any(
            _key(entity["name"]) == _key(mention)
            and entity["existing_id"] == nodes[canonical]["id"]
            for entity in entities
        ):
            failures.append(f"incorrect entity match for {mention}")

    observed_edges = [_edge(link, relationship_types) for link in links]
    expected_edges = {
        (_key(start), label, _key(end), status) for start, label, end, status in case["links"]
    }
    if case.get("ambiguous"):
        observed_edges = [
            edge
            for edge in observed_edges
            if not ((edge[0] in ambiguous or edge[2] in ambiguous) and edge[3] == "review")
        ]
    if len(observed_edges) != len(expected_edges) or set(observed_edges) != expected_edges:
        failures.append(
            f"links differ. Expected {sorted(expected_edges)}, got {sorted(observed_edges)}"
        )

    sources = [row["source"] for row in entities] + [row["evidence"] for row in links]
    supporting = [row["supporting_source"] for row in links if row.get("supporting_source")]
    if not all(_exact_source(brief, source) for source in [*sources, *supporting]):
        failures.append("an evidence passage does not match its source offset")
    if provider == "anthropic" and case.get("require_context") and not supporting:
        failures.append("the role relationship needs its project heading as evidence")
    if case.get("require_multiple_sections") and plan["sections"] < 2:
        failures.append("the long brief did not span multiple sections")
    method = "claude" if provider == "anthropic" else "local"
    if plan["method"] != method or plan["draft"] is not None:
        failures.append("unexpected provider or write proposal")
    return failures


def run(base: str, provider: str) -> bool:
    _local_url(base)
    cases = _read_cases()
    user = f"kickoff-smoke-{uuid4().hex[:8]}"
    passed = 0
    with httpx.Client(base_url=base, timeout=75, follow_redirects=False, trust_env=False) as client:
        client.headers["X-Octopus-CSRF"] = _sign_in(client, base, user)
        workspace = _result(
            client.post("/api/v1/workspaces", json={"name": user, "data_flag": "synthetic"}),
            "Create synthetic workspace",
        )
        root = f"/api/v1/workspaces/{workspace['id']}"
        status = _result(client.get(root + "/ai/status"), "Provider status")
        if status["provider"] != provider:
            raise SmokeError(f"The app is running in {status['provider']} mode.")
        _result(client.post(root + "/demo-seed"), "Load DGE")
        nodes = _node_map(client, root)
        node_types = _result(client.get(root + "/node-types"), "Read node types")
        relationship_types = _result(
            client.get(root + "/relationship-types"), "Read relationship types"
        )
        entity_types = {
            _key(name): row["key"] for row in node_types for name in (row["key"], row["label"])
        }
        drafts = _result(client.get(root + "/change-sets"), "Read Change Sets")
        for case in cases:
            template = case["prose"] if provider == "anthropic" else "\n".join(case["local"])
            brief = template.replace("{background}", _BACKGROUND)
            response = client.post(
                root + "/ai/project-kickoff",
                json={
                    "brief": brief,
                    "request_id": str(uuid4()),
                    "use_claude": provider == "anthropic",
                },
            )
            if response.is_success:
                faults = _score(
                    case, response.json(), brief, nodes, entity_types, relationship_types, provider
                )
            else:
                faults = [f"project kickoff returned HTTP {response.status_code}"]
            passed += not faults
            print(f"{'PASS' if not faults else 'FAIL'}  {case['id']}")
            for fault in faults:
                print(f"      {fault}")
        unchanged = _node_map(client, root) == nodes and (
            _result(client.get(root + "/change-sets"), "Read Change Sets") == drafts
        )
    print(
        f"{passed}/{len(cases)} kickoff cases passed. "
        f"Entities and drafts unchanged: {'yes' if unchanged else 'no'}."
    )
    return passed == len(cases) and unchanged


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://localhost:5173")
    parser.add_argument("--provider", choices=("fake", "anthropic"), default="fake")
    args = parser.parse_args()
    try:
        success = run(args.url, args.provider)
    except SmokeError as exc:
        parser.exit(1, f"{exc}\n")
    except (httpx.HTTPError, KeyError, TypeError, ValueError):
        parser.exit(
            1, "The kickoff evaluation could not finish. Check the local app and mock sign-in.\n"
        )
    raise SystemExit(0 if success else 1)


if __name__ == "__main__":
    main()
