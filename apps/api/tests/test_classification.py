"""Effective classification, record distribution and anti-laundering (M1.6 Task 3: SEC04).

``effective_distribution`` is the one server function every read (and, later, AI output and
egress) uses; downgrades stay 403 for every role and origin; ``derived_from`` floors every new
row. Synthetic data only."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from httpx import AsyncClient

from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.commands.policy import POLICY
from octopus.modules.graph.claims import UpdateClaim, handle_update_claim
from octopus.modules.graph.classification import Effective, effective_distribution
from octopus.modules.graph.commands import (
    CreateNode,
    CreateRelationship,
    UpdateNode,
    handle_create_node,
    handle_create_relationship,
    handle_update_node,
)
from octopus.modules.graph.evidence import AttachEvidence, handle_attach_evidence
from octopus.modules.graph.schemas import ClaimRef
from octopus.platform.db import workspace_session
from octopus.platform.errors import ForbiddenAction, ValidationFailed
from tests.conftest import create_test_session
from tests.helpers import Env, OwnerDB
from tests.test_cp3_hardening import _foreign_ws  # pyright: ignore[reportPrivateUsage]
from tests.test_workspaces import create_ws

SINCE_MARCH = {"from": {"date": "2026-03-01", "precision": "month"}, "to": {"status": "open"}}
SINCE_APRIL = {"from": {"date": "2026-04-01", "precision": "month"}, "to": {"status": "open"}}
STD: tuple[str, ...] = ()


@pytest.fixture
async def env(client: AsyncClient) -> Env:
    admin = await create_test_session("admin@synthetic.test", "Synthetic Admin")
    editor = await create_test_session("editor@synthetic.test", "Synthetic Editor")
    viewer = await create_test_session("viewer@synthetic.test", "Synthetic Viewer")
    ws = await create_ws(client, admin)
    for user, role in ((editor, "editor"), (viewer, "viewer")):
        r = await client.post(
            f"/api/v1/workspaces/{ws}/members",
            json={"email": user.email, "role": role, "reason": "Synthetic setup"},
            headers=admin.headers,
        )
        assert r.status_code == 201, r.text
    return Env(client, admin, editor, viewer, ws)


def _text(value: str) -> dict[str, Any]:
    return {"state": "value", "value": value}


class Scene:
    """Person (temporal ``title``), Secret Person (type default Internal Only), Project (context
    capable), a Reports To relationship type (context: Project) and an Internal Note type
    (relationship type default Internal Only)."""

    def __init__(self, env: Env) -> None:
        self.env = env

    async def build(self) -> Scene:
        env = self.env
        self.person = await env.node_type("Person")
        await env.admin_post(
            f"/node-types/{self.person['id']}/properties",
            {"label": "Title", "datatype": "short_text", "is_temporal": True},
        )
        self.secret = await env.admin_post(
            "/node-types", {"label": "Secret Person", "distribution_default": "internal_only"}
        )
        self.project = await env.admin_post(
            "/node-types", {"label": "Project", "is_context_capable": True}
        )
        self.rt = await env.rel_type("Reports To", context_type_ids=[self.project["id"]])
        self.internal_rt = await env.rel_type(
            "Internal Note",
            forward_label="noted about",
            inverse_label="noted by",
            distribution_default="internal_only",
        )
        self.pm = await self.create_node(
            self.person["key"],
            "Demo PM",
            properties={"title": _text("Programme lead")},
            property_validity={"title": SINCE_MARCH},
        )
        self.fde = await self.create_node(self.person["key"], "Demo FDE")
        return self

    async def create_node(self, type_key: str, name: str, **extra: Any) -> dict[str, Any]:
        r = await self.env.client.post(
            f"{self.env.root}/nodes",
            json={"node_type_key": type_key, "display_name": name, **extra},
            headers=self.env.editor.headers,
        )
        assert r.status_code == 201, r.text
        out: dict[str, Any] = r.json()
        return out

    async def create_rel(self, src: str, tgt: str, **extra: Any) -> Any:
        body = {
            "relationship_type_key": extra.pop("type_key", self.rt["key"]),
            "source_id": src,
            "target_id": tgt,
            **extra,
        }
        return await self.env.client.post(
            f"{self.env.root}/relationships", json=body, headers=self.env.editor.headers
        )

    async def rel(self, src: str, tgt: str, **extra: Any) -> dict[str, Any]:
        r = await self.create_rel(src, tgt, **extra)
        assert r.status_code == 201, r.text
        out: dict[str, Any] = r.json()
        return out

    async def node(self, node_id: str) -> dict[str, Any]:
        r = await self.env.client.get(
            f"{self.env.root}/nodes/{node_id}", headers=self.env.viewer.cookies
        )
        assert r.status_code == 200, r.text
        out: dict[str, Any] = r.json()
        return out

    async def relationship(self, rel_id: str) -> dict[str, Any]:
        r = await self.env.client.get(
            f"{self.env.root}/relationships/{rel_id}", headers=self.env.viewer.cookies
        )
        assert r.status_code == 200, r.text
        out: dict[str, Any] = r.json()
        return out

    async def attach(self, kind: str, target_id: str, **extra: Any) -> dict[str, Any]:
        r = await self.env.client.post(
            f"{self.env.root}/evidence",
            json={
                "target": {"kind": kind, "id": target_id},
                "source_type": "note",
                "title": "Synthetic note",
                **extra,
            },
            headers=self.env.editor.headers,
        )
        assert r.status_code == 201, r.text
        out: dict[str, Any] = r.json()
        return out


async def _effective(env: Env, refs: list[ClaimRef]) -> dict[ClaimRef, Effective]:
    ws = uuid.UUID(env.ws)
    async with workspace_session(ws, env.viewer.user_id) as s:
        return await effective_distribution(s, ws, refs)


def _ref(kind: str, claim_id: str) -> ClaimRef:
    return ClaimRef.model_validate({"kind": kind, "id": claim_id})


def _ctx(env: Env, user_id: uuid.UUID, **extra: Any) -> WorkspaceContext:
    return WorkspaceContext(
        workspace_id=uuid.UUID(env.ws), user_id=user_id, request_id="r-test", **extra
    )


async def _patch_claim(
    env: Env, kind: str, claim_id: str, version: int, body: Any, who: str = "editor"
) -> Any:
    return await env.client.patch(
        f"{env.root}/claims/{kind}/{claim_id}",
        json=body,
        headers={**getattr(env, who).headers, "If-Match": f'"{version}"'},
    )


async def _audit_keys(owner_db: OwnerDB, env: Env, command: str) -> list[list[str]]:
    rows = await owner_db.fetch(
        "SELECT field_keys FROM audit_event WHERE command = :c ORDER BY occurred_at, id",
        {"c": command},
        workspace_id=uuid.UUID(env.ws),
    )
    return [list(r["field_keys"]) for r in rows]


async def _stored(owner_db: OwnerDB, env: Env, table: str, row_id: str | uuid.UUID) -> str:
    [row] = await owner_db.fetch(
        f"SELECT distribution::text AS d FROM {table} WHERE id = :id",
        {"id": uuid.UUID(str(row_id))},
        workspace_id=uuid.UUID(env.ws),
    )
    return str(row["d"])


# --- effective_distribution: the rule table -------------------------------------------------

Case = Callable[[Scene, AsyncClient], Awaitable[list[tuple[ClaimRef, str, tuple[str, ...]]]]]


async def _plain(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    rel = await s.rel(s.fde["id"], s.pm["id"])
    value = s.pm["properties"]["title"]
    return [
        (_ref("node", s.pm["id"]), "standard", STD),
        (_ref("property_value", value["id"]), "standard", STD),
        (_ref("relationship", rel["id"]), "standard", STD),
    ]


async def _type_default(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    secret = await s.create_node(s.secret["key"], "Demo Secret")
    return [(_ref("node", secret["id"]), "internal_only", ("record", "type_default"))]


async def _evidence_on_value(
    s: Scene, _c: AsyncClient
) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    value = s.pm["properties"]["title"]
    await s.attach("property_value", value["id"], distribution="internal_only")
    return [
        (_ref("property_value", value["id"]), "internal_only", ("evidence",)),
        (_ref("node", s.pm["id"]), "standard", STD),
    ]


async def _owner(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    node = await s.create_node(
        s.person["key"],
        "Demo Internal PM",
        distribution="internal_only",
        properties={"title": _text("Synthetic lead")},
    )
    # The value is stamped from its definitions only; the owner raises it at read time.
    value = node["properties"]["title"]
    return [(_ref("property_value", value["id"]), "internal_only", ("owner",))]


async def _endpoint(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    secret = await s.create_node(s.secret["key"], "Demo Secret")
    rel = await s.rel(s.fde["id"], secret["id"])
    return [(_ref("relationship", rel["id"]), "internal_only", ("endpoint",))]


async def _context(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    proj = await s.create_node(s.project["key"], "Demo Project", distribution="internal_only")
    rel = await s.rel(s.fde["id"], s.pm["id"], context_node_id=proj["id"])
    return [(_ref("relationship", rel["id"]), "internal_only", ("context",))]


async def _evidence_on_rel(
    s: Scene, _c: AsyncClient
) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    rel = await s.rel(s.fde["id"], s.pm["id"])
    await s.attach("relationship", rel["id"], distribution="internal_only")
    return [
        (_ref("relationship", rel["id"]), "internal_only", ("evidence",)),
        (_ref("node", s.fde["id"]), "standard", STD),
        (_ref("node", s.pm["id"]), "standard", STD),
    ]


async def _participant(s: Scene, _c: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    env = s.env
    assignment = await env.admin_post(
        "/node-types", {"label": "Assignment", "is_association": True}
    )
    assigned_person = await env.rel_type(
        "Assigned Person",
        forward_label="assigns",
        inverse_label="assigned through",
        source_type_ids=[assignment["id"]],
        target_type_ids=[s.person["id"]],
    )
    assigned_to = await env.rel_type(
        "Assigned To",
        forward_label="assigned to",
        inverse_label="has assignment",
        source_type_ids=[assignment["id"]],
        target_type_ids=[s.project["id"]],
    )
    for role, rt, slot in (("assignee", assigned_person, 1), ("project", assigned_to, 2)):
        await env.admin_post(
            f"/node-types/{assignment['id']}/participants",
            {
                "role_key": role,
                "label": role.title(),
                "relationship_type_id": rt["id"],
                "display_slot": slot,
            },
        )
    internal = await s.create_node(
        s.person["key"], "Demo Internal FDE", distribution="internal_only"
    )
    proj = await s.create_node(s.project["key"], "Demo Project")
    node = await s.create_node(
        assignment["key"],
        "Demo Assignment",
        participants=[
            {"role_key": "assignee", "node_id": internal["id"]},
            {"role_key": "project", "node_id": proj["id"]},
        ],
    )
    assert node["distribution"] == "standard"  # named by hand: no derived-name floor
    [assignee] = [p for p in node["participants"] if p["role_key"] == "assignee"]
    rel = await s.relationship(assignee["relationship_id"])
    r = await env.act(rel, "archive")
    assert r.status_code == 200, r.text
    return [(_ref("node", node["id"]), "internal_only", ("participant",))]


async def _foreign(_s: Scene, client: AsyncClient) -> list[tuple[ClaimRef, str, tuple[str, ...]]]:
    _other, _ws_b, foreign = await _foreign_ws(client)
    return [
        (_ref("node", foreign["a"]["id"]), "absent", STD),
        (_ref("relationship", foreign["rel"]["id"]), "absent", STD),
        (_ref("node", str(uuid.uuid4())), "absent", STD),
    ]


@pytest.mark.parametrize(
    "case",
    [
        _plain,
        _type_default,
        _evidence_on_value,
        _owner,
        _endpoint,
        _context,
        _evidence_on_rel,
        _participant,
        _foreign,
    ],
    ids=lambda f: f.__name__.strip("_"),
)
async def test_effective_classification_cases(env: Env, client: AsyncClient, case: Case) -> None:
    s = await Scene(env).build()
    expected = await case(s, client)
    got = await _effective(env, [ref for ref, _, _ in expected])
    for ref, distribution, reasons in expected:
        if distribution == "absent":
            assert ref not in got
            continue
        assert got[ref] == Effective(distribution=distribution, reasons=reasons), ref  # type: ignore[arg-type]


async def test_claim_out_carries_effective(env: Env, client: AsyncClient) -> None:
    s = await Scene(env).build()
    secret = await s.create_node(s.secret["key"], "Demo Secret")
    out = await s.node(secret["id"])
    assert out["claim"]["distribution"] == "internal_only"
    assert out["claim"]["effective_distribution"] == "internal_only"
    assert out["claim"]["effective_reasons"] == ["record", "type_default"]

    value = s.pm["properties"]["title"]
    await s.attach("property_value", value["id"], distribution="internal_only")
    pm = await s.node(s.pm["id"])
    assert pm["claim"]["effective_distribution"] == "standard"
    assert pm["claim"]["effective_reasons"] == []
    title = pm["properties"]["title"]["claim"]
    assert (title["distribution"], title["effective_distribution"]) == ("standard", "internal_only")
    assert title["effective_reasons"] == ["evidence"]

    rel = await s.rel(s.fde["id"], secret["id"])
    out = await s.relationship(rel["id"])
    assert out["claim"]["distribution"] == "standard"
    assert out["claim"]["effective_distribution"] == "internal_only"
    assert out["claim"]["effective_reasons"] == ["endpoint"]
    [row] = await env.node_rels(s.fde["id"])
    assert row["claim"]["effective_distribution"] == "internal_only"
    assert row["claim"]["effective_reasons"] == ["endpoint"]


# --- record distribution on relationships and values ----------------------------------------


async def test_relationship_record_distribution(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    r = await s.create_rel(s.fde["id"], s.pm["id"], distribution="internal_only")
    assert r.status_code == 201, r.text
    assert r.json()["claim"]["distribution"] == "internal_only"
    assert "distribution" in (await _audit_keys(owner_db, env, "graph.create_relationship"))[-1]

    r = await s.create_rel(
        s.fde["id"], s.pm["id"], type_key=s.internal_rt["key"], distribution="standard"
    )
    assert r.status_code == 422, r.text
    assert [(e["loc"], e["code"]) for e in r.json()["errors"]] == [
        (["distribution"], "distribution_below_default")
    ]

    rel = await s.rel(s.pm["id"], s.fde["id"])
    assert rel["claim"]["distribution"] == "standard"
    r = await _patch_claim(
        env, "relationship", rel["id"], rel["version"], {"distribution": "internal_only"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["claim"]["distribution"] == "internal_only"
    assert r.json()["claim"]["effective_reasons"] == ["record"]
    version = r.json()["owner_version"]
    assert (await _audit_keys(owner_db, env, "graph.update_claim"))[-1] == ["distribution"]

    for who in ("editor", "admin"):
        r = await _patch_claim(
            env, "relationship", rel["id"], version, {"distribution": "standard"}, who
        )
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
        assert "administrator governance" in r.json()["detail"]
    for user in (env.editor, env.admin):
        with pytest.raises(ForbiddenAction):
            await dispatch(
                _ctx(env, user.user_id, origin="ai"),
                UpdateClaim(
                    target=_ref("relationship", rel["id"]),
                    expected_version=version,
                    distribution="standard",
                ),
                handle_update_claim,
            )
    assert await _stored(owner_db, env, "relationship", rel["id"]) == "internal_only"
    assert (await s.relationship(rel["id"]))["version"] == version
    assert len(await _audit_keys(owner_db, env, "graph.update_claim")) == 1


async def test_value_record_distribution_upgrade_only(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    value = s.pm["properties"]["title"]
    r = await _patch_claim(
        env, "property_value", value["id"], s.pm["version"], {"distribution": "internal_only"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["claim"]["distribution"] == "internal_only"
    version = r.json()["owner_version"]
    assert version == s.pm["version"] + 1
    assert (await _audit_keys(owner_db, env, "graph.update_claim")) == [["distribution"]]

    for who in ("editor", "admin"):
        r = await _patch_claim(
            env, "property_value", value["id"], version, {"distribution": "standard"}, who
        )
        assert r.status_code == 403, r.text
        assert r.json()["type"] == "forbidden_action"
    with pytest.raises(ForbiddenAction):
        await dispatch(
            _ctx(env, env.editor.user_id, origin="ai"),
            UpdateClaim(
                target=_ref("property_value", value["id"]),
                expected_version=version,
                distribution="standard",
            ),
            handle_update_claim,
        )
    assert await _stored(owner_db, env, "property_value", value["id"]) == "internal_only"
    pm = await s.node(s.pm["id"])
    assert pm["version"] == version
    assert pm["properties"]["title"]["claim"]["distribution"] == "internal_only"
    # A no-op upgrade writes nothing.
    r = await _patch_claim(
        env, "property_value", value["id"], version, {"distribution": "internal_only"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["owner_version"] == version
    assert len(await _audit_keys(owner_db, env, "graph.update_claim")) == 1


async def test_supersede_keeps_evidence_classification(env: Env, owner_db: OwnerDB) -> None:
    """Review Focus 1: re-entering the same value never sheds Internal Only evidence."""
    s = await Scene(env).build()
    old = s.pm["properties"]["title"]
    assert old["claim"]["distribution"] == "standard"
    evidence = await s.attach("property_value", old["id"], distribution="internal_only")
    r = await env.client.patch(
        f"{env.root}/nodes/{s.pm['id']}",
        json={
            "properties": {"title": _text("Programme lead")},
            "property_validity": {"title": SINCE_APRIL},
        },
        headers={**env.editor.headers, "If-Match": f'"{s.pm["version"]}"'},
    )
    assert r.status_code == 200, r.text
    new = r.json()["properties"]["title"]
    assert new["id"] != old["id"]
    assert new["claim"]["distribution"] == "internal_only"
    assert new["claim"]["effective_reasons"] == ["record"]
    assert await _stored(owner_db, env, "property_value", new["id"]) == "internal_only"
    links = await owner_db.fetch(
        "SELECT property_value_id FROM evidence_link WHERE evidence_id = :e",
        {"e": uuid.UUID(evidence["id"])},
        workspace_id=uuid.UUID(env.ws),
    )
    assert [row["property_value_id"] for row in links] == [uuid.UUID(old["id"])]


# --- anti-laundering: derived_from ----------------------------------------------------------


async def test_derived_from_floor(env: Env, owner_db: OwnerDB) -> None:
    s = await Scene(env).build()
    ctx = _ctx(env, env.editor.user_id, derived_from="internal_only")

    created = await dispatch(
        ctx,
        CreateNode.model_validate(
            {
                "node_type_key": s.person["key"],
                "display_name": "Demo Derived",
                "properties": {"title": _text("Derived lead")},
            }
        ),
        handle_create_node,
    )
    node = created.value
    assert node.distribution == "internal_only"
    assert await _stored(owner_db, env, "property_value", node.properties["title"].id) == (
        "internal_only"
    )

    rel = await dispatch(
        ctx,
        CreateRelationship(
            relationship_type_key=s.rt["key"],
            source_id=uuid.UUID(s.fde["id"]),
            target_id=uuid.UUID(s.pm["id"]),
        ),
        handle_create_relationship,
    )
    assert await _stored(owner_db, env, "relationship", rel.value.id) == "internal_only"

    updated = await dispatch(
        ctx,
        UpdateNode.model_validate(
            {
                "node_id": s.fde["id"],
                "expected_version": s.fde["version"],
                "properties": {"title": _text("Derived title")},
            }
        ),
        handle_update_node,
    )
    assert updated.value.distribution == "standard"  # the node itself was not derived
    value_id = updated.value.properties["title"].id
    assert await _stored(owner_db, env, "property_value", value_id) == "internal_only"

    attached = await dispatch(
        ctx,
        AttachEvidence(target=_ref("node", s.pm["id"]), source_type="note", title="Derived note"),
        handle_attach_evidence,
    )
    assert attached.value.distribution == "internal_only"

    explicit: list[tuple[Any, Any]] = [
        (
            CreateNode(
                node_type_key=s.person["key"],
                display_name="Demo Laundered",
                distribution="standard",
            ),
            handle_create_node,
        ),
        (
            CreateRelationship(
                relationship_type_key=s.rt["key"],
                source_id=uuid.UUID(s.pm["id"]),
                target_id=uuid.UUID(s.fde["id"]),
                distribution="standard",
            ),
            handle_create_relationship,
        ),
        (
            AttachEvidence(
                target=_ref("node", s.pm["id"]),
                source_type="note",
                title="Laundered note",
                distribution="standard",
            ),
            handle_attach_evidence,
        ),
    ]
    for cmd, handler in explicit:
        with pytest.raises(ValidationFailed) as exc:
            await dispatch(ctx, cmd, handler)
        assert [(e["loc"], e["code"]) for e in exc.value.extra["errors"]] == [
            (["distribution"], "distribution_below_source")
        ], cmd.name


async def test_no_downgrade_path_for_ai(env: Env, owner_db: OwnerDB) -> None:
    assert not [key for key in POLICY if "downgrade" in key]
    s = await Scene(env).build()
    node = await s.create_node(s.person["key"], "Demo Internal", distribution="internal_only")
    rel = await s.rel(s.fde["id"], s.pm["id"], distribution="internal_only")
    value = s.pm["properties"]["title"]
    r = await _patch_claim(
        env, "property_value", value["id"], s.pm["version"], {"distribution": "internal_only"}
    )
    assert r.status_code == 200, r.text
    pm_version = r.json()["owner_version"]

    r = await env.client.patch(
        f"{env.root}/nodes/{node['id']}",
        json={"distribution": "standard"},
        headers={**env.admin.headers, "If-Match": f'"{node["version"]}"'},
    )
    assert r.status_code == 403, r.text
    targets = [
        (_ref("node", node["id"]), node["version"]),
        (_ref("relationship", rel["id"]), rel["version"]),
        (_ref("property_value", value["id"]), pm_version),
    ]
    for kind, claim_id, version in ((t.kind, str(t.id), v) for t, v in targets):
        r = await _patch_claim(env, kind, claim_id, version, {"distribution": "standard"}, "admin")
        assert r.status_code == 403, (kind, r.text)
    for user in (env.editor, env.admin):
        ai = _ctx(env, user.user_id, origin="ai")
        with pytest.raises(ForbiddenAction):
            await dispatch(
                ai,
                UpdateNode(
                    node_id=uuid.UUID(node["id"]),
                    expected_version=node["version"],
                    distribution="standard",
                ),
                handle_update_node,
            )
        for target, version in targets:
            with pytest.raises(ForbiddenAction):
                await dispatch(
                    ai,
                    UpdateClaim(target=target, expected_version=version, distribution="standard"),
                    handle_update_claim,
                )
    assert await _stored(owner_db, env, "node", node["id"]) == "internal_only"
    assert await _stored(owner_db, env, "relationship", rel["id"]) == "internal_only"
    assert await _stored(owner_db, env, "property_value", value["id"]) == "internal_only"


async def test_evidence_default_follows_effective(env: Env) -> None:
    """Task 2 carry: omitted evidence distribution = the target's effective classification,
    including its existing evidence and the endpoints' type defaults."""
    s = await Scene(env).build()
    value = s.pm["properties"]["title"]
    await s.attach("property_value", value["id"], distribution="internal_only")
    assert (await s.attach("property_value", value["id"]))["distribution"] == "internal_only"
    secret = await s.create_node(s.secret["key"], "Demo Secret")
    rel = await s.rel(s.fde["id"], secret["id"])
    assert rel["claim"]["distribution"] == "standard"
    assert (await s.attach("relationship", rel["id"]))["distribution"] == "internal_only"
    plain = await s.rel(s.pm["id"], s.fde["id"])
    assert (await s.attach("relationship", plain["id"]))["distribution"] == "standard"


@pytest.mark.parametrize("source", ["record", "evidence"])
async def test_clear_then_reenter_keeps_classification(
    env: Env, owner_db: OwnerDB, source: str
) -> None:
    """Fix round 1: clearing an Internal Only value and re-entering it never launders it."""
    s = await Scene(env).build()
    old = s.pm["properties"]["title"]
    version = s.pm["version"]
    if source == "record":
        r = await _patch_claim(
            env, "property_value", old["id"], version, {"distribution": "internal_only"}
        )
        assert r.status_code == 200, r.text
        version = r.json()["owner_version"]
    else:
        await s.attach("property_value", old["id"], distribution="internal_only")

    async def patch(body: dict[str, Any], v: int) -> dict[str, Any]:
        r = await env.client.patch(
            f"{env.root}/nodes/{s.pm['id']}",
            json=body,
            headers={**env.editor.headers, "If-Match": f'"{v}"'},
        )
        assert r.status_code == 200, r.text
        out: dict[str, Any] = r.json()
        return out

    cleared = await patch({"properties": {"title": None}}, version)
    assert "title" not in cleared["properties"]
    again = await patch({"properties": {"title": _text("Programme lead")}}, cleared["version"])
    new = again["properties"]["title"]
    assert new["id"] != old["id"]
    assert new["claim"]["distribution"] == "internal_only"
    assert await _stored(owner_db, env, "property_value", new["id"]) == "internal_only"
