"""Bootstrap runs: import a file, review its schema, answer matches, stage record batches.

A run is private to the member who started it (RLS on ``bootstrap_run``). Everything it
creates goes through the same reviewed commands as the manual forms: the schema through an
administrator's confirmation, records through Change Sets that any editor can review.
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from asyncio import timeout
from dataclasses import dataclass
from datetime import date, datetime
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, TypeAdapter
from sqlalchemy import text
from starlette.concurrency import run_in_threadpool

from octopus.modules.ai.budget import PilotLimitReached
from octopus.modules.ai.provider import ProviderUnavailable
from octopus.modules.bootstrap import ingest
from octopus.modules.bootstrap.categories import widen_categories
from octopus.modules.bootstrap.icons import suggest_icons
from octopus.modules.bootstrap.infer import local_analysis, tag_opportunities
from octopus.modules.bootstrap.models import (
    ClientEntryCandidate,
    Extraction,
    LinkCandidate,
    NodeTypeProposal,
    NoteCandidate,
    RecordCandidate,
    RecordValue,
    SchemaProposal,
    Span,
)
from octopus.modules.bootstrap.plan import (
    ExistingEdge,
    Plan,
    build_plan,
    group_client_entries,
    item_id,
)
from octopus.modules.bootstrap.provider import (
    BootstrapExtractor,
    ExtractedRecord,
    RecordExtraction,
)
from octopus.modules.bootstrap.resolve import (
    Decision,
    ExistingNode,
    Question,
    Resolution,
    resolve,
)
from octopus.modules.bootstrap.schema import (
    ApplySchema,
    add_scan,
    apply_merges,
    check,
    consolidation_input,
    fingerprint,
    handle_apply_schema,
    locate,
    merge_same_relationships,
    pending_changes,
    reconcile,
)
from octopus.modules.bootstrap.values import key, loose_key, singular
from octopus.modules.changesets.schemas import StageIn
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.client.service import list_entries
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.channels import list_channels
from octopus.modules.graph.groups import list_groups
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.workspaces.queries import fetch_member, get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl, NoControlMultiline

Phase = Literal["scanning", "schema_review", "extracting", "staging"]
# Small enough that one reading lists every record of a dense who's-who page.
PROSE_SECTION = 4000
PARSE_SECONDS = 30
MAX_UPLOAD = (ingest.MAX_FILE_BYTES * 4) // 3 + 8
_PREVIEW = 200


# The second reading of a section gets what is left of the step's time (see api.STEP_SECONDS).
SECOND_READING_SECONDS: Final = 60
MAX_INSTRUCTIONS: Final = 8000
type Instructions = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=MAX_INSTRUCTIONS), NoControlMultiline
]


class BootstrapCreateRunIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    filename: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255), NoControl
    ]
    content_base64: Annotated[str, StringConstraints(min_length=1, max_length=MAX_UPLOAD)]
    use_claude: bool = False
    # How Claude should model this client; sent with every Claude call of the import.
    instructions: Instructions = ""


class BootstrapProposalIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int
    proposal: SchemaProposal


class BootstrapApplyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int
    fingerprint: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class BootstrapDecisionsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int
    decisions: dict[Annotated[str, StringConstraints(max_length=400)], Decision] = Field(
        max_length=500
    )


class BootstrapVersionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int


class BootstrapQuestionOut(BaseModel):
    id: str
    type_label: str
    name: str
    other_name: str
    existing_node_id: UUID | None
    quote: str


class BootstrapRecordPreview(BaseModel):
    key: str
    name: str
    type_label: str
    status: Literal["existing", "new", "waiting", "not_in_schema"]
    aliases: list[str]
    values: int
    conflicts: list[str]
    node_id: UUID | None
    notes: int = 0
    starts_on: date | None = None


class BootstrapLinkPreview(BaseModel):
    source_key: str
    target_key: str
    label: str


class BootstrapClientEntryPreview(BaseModel):
    title: str
    text: str
    claim_type: str
    quote: str


class BootstrapBatchOut(BaseModel):
    change_set_id: UUID
    title: str
    status: Literal["draft", "applied", "rejected", "undone"]
    items: int


class BootstrapProgressOut(BaseModel):
    records: int
    existing: int
    to_create: int
    waiting_for_answers: int
    not_in_schema: int
    values_to_fill: int
    values_not_converted: int
    conflicts: int
    links: int
    links_existing: int
    links_ready: int
    links_waiting: int
    links_unresolved: int
    skipped: int


class BootstrapRunSummary(BaseModel):
    id: UUID
    filename: str
    file_format: str
    method: Literal["local", "claude"]
    instructions: str = ""
    phase: Phase
    sections: int
    cursor: int
    version: int
    created_at: datetime
    updated_at: datetime


class BootstrapRunOut(BootstrapRunSummary):
    proposal: SchemaProposal
    proposal_fingerprint: str
    schema_changes: int
    problems: list[str]
    questions: list[BootstrapQuestionOut]
    records: list[BootstrapRecordPreview]
    links: list[BootstrapLinkPreview] = Field(default_factory=lambda: list[BootstrapLinkPreview]())
    client_entries: list[BootstrapClientEntryPreview] = Field(
        default_factory=lambda: list[BootstrapClientEntryPreview]()
    )
    progress: BootstrapProgressOut | None
    batches: list[BootstrapBatchOut]
    review: list[str]
    people: list[BootstrapPersonOut] = Field(default_factory=lambda: list[BootstrapPersonOut]())
    suggested_me: str | None = None
    tasks: list[str] = Field(
        default_factory=lambda: list[str](),
        description="Tasks Create graph will add for what the file leaves missing.",
    )
    created: BootstrapCreatedOut | None = None
    # False while Create graph has stopped part-way: clicking it again continues.
    complete: bool = True


class BootstrapPersonOut(BaseModel):
    """A person found in the file, offered as "this is me" before creating the graph."""

    key: str
    name: str


class BootstrapCreatedOut(BaseModel):
    records: int = 0
    links: int = 0
    client_entries: int = 0
    notes: int = 0
    tasks: int = 0


class BootstrapStageOut(BaseModel):
    run: BootstrapRunOut
    change_set_id: UUID | None
    message: str


_EXTRACTION = TypeAdapter(Extraction)
_COLUMNS = (
    "id, filename, file_format, method, instructions, phase, sections, cursor, version, "
    "created_at, updated_at"
)


async def _member(ctx: WorkspaceContext, *, write: bool = True) -> str:
    """Workspace member; editors and administrators for anything that writes."""
    if ctx.workspace_id is None:
        raise NotFound()
    workspace = await get_workspace(ctx)
    if write and workspace.role not in ("admin", "editor"):
        raise ForbiddenAction()
    return workspace.role


def _decode(content: str) -> bytes:
    try:
        return base64.b64decode(content, validate=True)
    except (binascii.Error, ValueError):
        raise ValidationFailed("The uploaded file could not be read.") from None


def prose_sections(document: str) -> list[tuple[int, str]]:
    """Contiguous runs of non-table text, at most PROSE_SECTION characters each."""
    out: list[tuple[int, str]] = []
    start: int | None = None
    offset = 0
    in_table = False

    def flush(end: int) -> None:
        nonlocal start
        if start is not None and document[start:end].strip():
            for sub_offset, chunk in ingest.sections(document[start:end], PROSE_SECTION):
                out.append((start + sub_offset, chunk))
        start = None

    for line in document.split("\n"):
        line_start = offset
        offset += len(line) + 1
        if line.startswith("## Table: "):
            flush(line_start)
            in_table = True
            continue
        if in_table:
            if not line.strip():
                in_table = False
            continue
        if start is None:
            start = line_start
    flush(min(offset, len(document)))
    return out


async def _ontology(ctx: WorkspaceContext) -> tuple[Any, Any, Any]:
    return (
        await list_node_types(ctx, False),
        await list_relationship_types(ctx, False),
        await list_groups(ctx),
    )


async def _row(ctx: WorkspaceContext, run_id: UUID) -> dict[str, Any]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        row = (
            (
                await session.execute(
                    text(
                        f"SELECT {_COLUMNS}, document, proposal, local_records, records, "  # noqa: S608 - static
                        "decisions, staged, create_state FROM bootstrap_run "
                        "WHERE workspace_id = :ws AND id = :id"
                    ),
                    {"ws": ctx.workspace_id, "id": run_id},
                )
            )
            .mappings()
            .one_or_none()
        )
    if row is None:
        raise NotFound()
    return dict(row)


async def _save(ctx: WorkspaceContext, run_id: UUID, version: int, **fields: Any) -> None:
    sets = ", ".join(
        f"{name} = CAST(:{name} AS jsonb)" if name in _JSON else f"{name} = :{name}"
        for name in fields
    )
    params = {name: json.dumps(value) if name in _JSON else value for name, value in fields.items()}
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        updated = (
            await session.execute(
                text(
                    f"UPDATE bootstrap_run SET {sets}, version = version + 1, updated_at = now() "  # noqa: S608 - names are fixed
                    "WHERE workspace_id = :ws AND id = :id AND version = :version RETURNING id"
                ),
                {**params, "ws": ctx.workspace_id, "id": run_id, "version": version},
            )
        ).scalar_one_or_none()
    if updated is None:
        raise VersionConflict("The import changed. Refresh and try again.")


_JSON = frozenset(("proposal", "local_records", "records", "decisions", "staged", "create_state"))


async def create_run(
    ctx: WorkspaceContext, body: BootstrapCreateRunIn, extractor: BootstrapExtractor | None
) -> BootstrapRunOut:
    await _member(ctx)
    if body.use_claude and extractor is None:
        raise ValidationFailed("Claude requires a configured provider.")
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        existing = (
            await session.execute(
                text(
                    "SELECT id FROM bootstrap_run WHERE workspace_id = :ws AND user_id = :uid "
                    "AND request_id = :rid"
                ),
                {"ws": ctx.workspace_id, "uid": ctx.user_id, "rid": body.request_id},
            )
        ).scalar_one_or_none()
    if existing is not None:
        return await get_run(ctx, existing)
    try:
        # Parsing is CPU-bound: keep it off the event loop and bound its time.
        async with timeout(PARSE_SECONDS):
            document = await run_in_threadpool(
                ingest.parse, body.filename, _decode(body.content_base64)
            )
    except TimeoutError:
        raise ValidationFailed(
            "The file took too long to read. Split it and import each part."
        ) from None
    proposal, local = local_analysis(document)
    merge_same_relationships(proposal, [local])
    suggest_icons(proposal)
    node_types, rel_types, groups = await _ontology(ctx)
    reconcile(proposal, node_types, rel_types, groups)
    sections = prose_sections(document.text) if body.use_claude else []
    phase: Phase = "scanning" if sections else "schema_review"
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        run_id = (
            await session.execute(
                text("""
                    INSERT INTO bootstrap_run (
                        workspace_id, user_id, request_id, filename, file_format, method,
                        instructions, phase, document, sections, proposal, local_records, records
                    ) VALUES (
                        :ws, :uid, :rid, :filename, :format, :method, :instructions, :phase,
                        :document, :sections, CAST(:proposal AS jsonb), CAST(:local AS jsonb),
                        CAST(:records AS jsonb)
                    ) RETURNING id
                """),
                {
                    "ws": ctx.workspace_id,
                    "uid": ctx.user_id,
                    "rid": body.request_id,
                    "filename": body.filename,
                    "format": ingest.file_format(body.filename),
                    "method": "claude" if body.use_claude else "local",
                    "instructions": body.instructions if body.use_claude else "",
                    "phase": phase,
                    "document": document.text,
                    "sections": len(sections),
                    "proposal": proposal.model_dump_json(),
                    "local": local.model_dump_json(),
                    "records": Extraction().model_dump_json(),
                },
            )
        ).scalar_one()
    return await get_run(ctx, run_id)


async def list_runs(ctx: WorkspaceContext) -> list[BootstrapRunSummary]:
    await _member(ctx, write=False)
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        rows = (
            await session.execute(
                text(
                    f"SELECT {_COLUMNS} FROM bootstrap_run WHERE workspace_id = :ws "  # noqa: S608 - static
                    "ORDER BY created_at DESC LIMIT 20"
                ),
                {"ws": ctx.workspace_id},
            )
        ).mappings()
        return [BootstrapRunSummary.model_validate(dict(row)) for row in rows]


async def delete_run(ctx: WorkspaceContext, run_id: UUID) -> None:
    await _member(ctx)
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        deleted = (
            await session.execute(
                text(
                    "DELETE FROM bootstrap_run WHERE workspace_id = :ws AND id = :id RETURNING id"
                ),
                {"ws": ctx.workspace_id, "id": run_id},
            )
        ).scalar_one_or_none()
    if deleted is None:
        raise NotFound()


def _type_label(proposal: SchemaProposal, type_ref: str) -> str:
    return next((n.label for n in proposal.node_types if n.ref == type_ref), type_ref)


async def _snapshot(ctx: WorkspaceContext) -> tuple[list[ExistingNode], set[ExistingEdge]]:
    async with workspace_session(ctx.workspace_id, ctx.user_id, stable_snapshot=True) as session:
        nodes = (
            await session.execute(
                text("""
                    SELECT n.id, n.version, n.display_name, n.groups, t.key AS type_key,
                        COALESCE((SELECT array_agg(a.alias) FROM node_alias a
                                  WHERE a.workspace_id = n.workspace_id AND a.node_id = n.id),
                                 '{}') AS aliases,
                        COALESCE((SELECT array_agg(DISTINCT d.key) FROM property_value v
                                  JOIN property_def d ON d.workspace_id = v.workspace_id
                                   AND d.id = v.property_def_id
                                  WHERE v.workspace_id = n.workspace_id AND v.node_id = n.id
                                    AND v.lifecycle = 'active' AND v.superseded_by_id IS NULL
                                    AND v.value_state = 'value'), '{}') AS filled
                    FROM node n JOIN node_type t
                      ON t.workspace_id = n.workspace_id AND t.id = n.node_type_id
                    WHERE n.workspace_id = :ws AND n.lifecycle = 'active'
                """),
                {"ws": ctx.workspace_id},
            )
        ).mappings()
        existing = [
            ExistingNode(
                id=row["id"],
                version=row["version"],
                type_key=row["type_key"],
                display_name=row["display_name"],
                aliases=tuple(row["aliases"]),
                groups=tuple(row["groups"]),
                filled=frozenset(row["filled"]),
            )
            for row in nodes
        ]
        edges = (
            await session.execute(
                text("""
                    SELECT rt.key, r.source_id, r.target_id FROM relationship r
                    JOIN relationship_type rt
                      ON rt.workspace_id = r.workspace_id AND rt.id = r.relationship_type_id
                    WHERE r.workspace_id = :ws AND r.lifecycle = 'active'
                """),
                {"ws": ctx.workspace_id},
            )
        ).all()
    return existing, {ExistingEdge(row[0], row[1], row[2]) for row in edges}


async def _batches(
    ctx: WorkspaceContext, staged: list[dict[str, Any]]
) -> tuple[list[BootstrapBatchOut], set[str]]:
    batches: list[BootstrapBatchOut] = []
    skipped: set[str] = set()
    for entry in staged:
        try:
            change_set = await get_change_set(ctx, UUID(entry["change_set_id"]))
        except NotFound:
            continue
        keys: dict[str, str] = entry["keys"]
        batches.append(
            BootstrapBatchOut(
                change_set_id=change_set.id,
                title=change_set.title,
                status=change_set.status,
                items=len(change_set.items),
            )
        )
        if change_set.status in ("rejected", "undone"):
            skipped.update(keys.values())
        elif change_set.status == "applied" and change_set.application is not None:
            applied = {str(i) for i in change_set.application.applied}
            skipped.update(k for i, k in keys.items() if i not in applied)
    return batches, skipped


async def _plan(ctx: WorkspaceContext, row: dict[str, Any], skipped: set[str]) -> Plan:
    proposal = SchemaProposal.model_validate(row["proposal"])
    local = _EXTRACTION.validate_python(row["local_records"])
    extracted = _EXTRACTION.validate_python(row["records"])
    node_types, rel_types, groups = await _ontology(ctx)
    existing, edges = await _snapshot(ctx)
    entry_titles = {key(e.title) for e in await list_entries(ctx)}
    channels = {key(c.name): c.id for c in await list_channels(ctx) if not c.archived}
    return build_plan(
        channels=channels,
        run_id=row["id"],
        filename=row["filename"],
        proposal=proposal,
        records=[*local.records, *extracted.records],
        links=[*local.links, *extracted.links],
        client_entries=extracted.client_entries,
        entry_titles=entry_titles,
        decisions=row["decisions"],
        node_types=node_types,
        rel_types=rel_types,
        group_names={key(g.name): g.name for g in groups},
        group_categories={key(g.name): g.category_id for g in groups},
        existing=existing,
        edges=edges,
        skipped=skipped,
    )


async def get_run(ctx: WorkspaceContext, run_id: UUID) -> BootstrapRunOut:
    await _member(ctx, write=False)
    row = await _row(ctx, run_id)
    return await _out(ctx, row)


def _link_previews(
    proposal: SchemaProposal, resolution: Resolution, links: list[LinkCandidate]
) -> list[BootstrapLinkPreview]:
    """Links between previewed records, for the import's graph preview."""
    labels = {r.ref: r.forward_label for r in proposal.relationship_types}

    def find(name: str) -> str | None:
        found = resolution.index.get(loose_key(name), [])
        return found[0] if len(found) == 1 else None

    out: list[BootstrapLinkPreview] = []
    seen: set[tuple[str, str, str]] = set()
    for link in links:
        source, target = find(link.source), find(link.target)
        label = labels.get(link.relationship_ref, link.relationship_ref)
        if source is None or target is None or source == target:
            continue
        if (source, target, label) in seen or len(out) >= 500:
            continue
        seen.add((source, target, label))
        out.append(BootstrapLinkPreview(source_key=source, target_key=target, label=label))
    return out


async def preview_resolution(
    ctx: WorkspaceContext, row: dict[str, Any], proposal: SchemaProposal
) -> Resolution:
    """The records as they will be resolved, before the schema exists: new types get a
    placeholder key, so they only merge within the file, never with existing records."""
    local = _EXTRACTION.validate_python(row["local_records"])
    extracted = _EXTRACTION.validate_python(row["records"])
    type_keys = {n.ref: n.existing_key or f"~new:{n.ref}" for n in proposal.node_types if n.include}
    existing, _ = await _snapshot(ctx)
    return resolve([*local.records, *extracted.records], existing, type_keys, row["decisions"])


def date_task_title(kind: str, name: str, filename: str) -> str:
    return f"Add the {kind} {name} with its date (not in {filename})"[:200]


def question_task_title(name: str, other: str, type_label: str) -> str:
    return f"Check whether {name} and {other} are the same {type_label.lower()}"[:200]


@dataclass(frozen=True)
class TaskNeed:
    """Something the file leaves missing, turned into a task by Create graph."""

    title: str
    span: Span
    record: str | None = None  # the record it's about, by name, once it exists
    type_ref: str | None = None
    # Actionable kinds: missing_fields lists the property keys; same_records names the record
    # ``record`` may be the same as (an existing node, or another record of the file by name).
    kind: str = "general"
    missing_keys: tuple[str, ...] = ()
    other_name: str | None = None
    other_node: UUID | None = None


def question_need(q: Question, type_label: str) -> TaskNeed:
    """A possible duplicate kept apart: a task to check whether the two records are the same."""
    return TaskNeed(
        question_task_title(q.name, q.other_name, type_label),
        q.span,
        q.name,
        q.type_ref,
        kind="same_records",
        other_name=q.other_name if q.other_node is None else None,
        other_node=q.other_node,
    )


def missing_tasks(
    proposal: SchemaProposal,
    resolution: Resolution,
    node_types: dict[str, Any],
    filename: str,
) -> list[TaskNeed]:
    """Undated events and milestones, required fields of existing types the file leaves
    empty, and possible duplicates to check."""
    out: list[TaskNeed] = []
    by_ref = {n.ref: n for n in proposal.node_types if n.include}
    for cluster in sorted(resolution.clusters.values(), key=lambda c: (c.type_ref, key(c.name))):
        node = by_ref.get(cluster.type_ref)
        if node is None or cluster.existing is not None or node.ref == "opportunity":
            continue
        span = cluster.spans[0]
        if (node.is_event or node.is_milestone) and cluster.starts_on is None:
            kind = "event" if node.is_event else "milestone"
            out.append(TaskNeed(date_task_title(kind, cluster.name, filename), span))
            continue
        existing_type = node_types.get(node.existing_key or "")
        if existing_type is None:
            continue
        filled = {
            p.existing_key for p in node.properties if p.ref in cluster.values and p.existing_key
        }
        missing = [
            p for p in existing_type.properties if p.required_for_complete and p.key not in filled
        ]
        if missing:
            title = f"Complete {cluster.name}: add {', '.join(p.label for p in missing)}"[:200]
            out.append(
                TaskNeed(
                    title,
                    span,
                    cluster.name,
                    cluster.type_ref,
                    kind="missing_fields",
                    missing_keys=tuple(p.key for p in missing),
                )
            )
    for q in resolution.questions:
        out.append(question_need(q, _type_label(proposal, q.type_ref)))
    return out


def task_titles(
    proposal: SchemaProposal,
    resolution: Resolution,
    node_types: dict[str, Any],
    filename: str,
) -> list[str]:
    return [t.title for t in missing_tasks(proposal, resolution, node_types, filename)]


async def created_counts(
    ctx: WorkspaceContext, staged: list[dict[str, Any]]
) -> BootstrapCreatedOut:
    """What the import's applied change sets created."""
    out = BootstrapCreatedOut()
    for entry in staged:
        try:
            change_set = await get_change_set(ctx, UUID(entry["change_set_id"]))
        except NotFound:
            continue
        if change_set.status != "applied" or change_set.application is None:
            continue
        applied = set(change_set.application.applied)
        for item in change_set.items:
            if item.id not in applied:
                continue
            if item.action in ("create_node", "create_opportunity"):
                out.records += 1
            elif item.action == "create_relationship":
                out.links += 1
            elif item.action == "create_client_entry":
                out.client_entries += 1
            elif item.action == "create_note":
                out.notes += 1
            elif item.action == "create_task":
                out.tasks += 1
    return out


async def _out(ctx: WorkspaceContext, row: dict[str, Any]) -> BootstrapRunOut:
    proposal = SchemaProposal.model_validate(row["proposal"])
    local = _EXTRACTION.validate_python(row["local_records"])
    extracted = _EXTRACTION.validate_python(row["records"])
    review: list[str] = []
    excluded = local.excluded + extracted.excluded
    if excluded:
        review.append(f"Left out {excluded} candidates whose source quote could not be verified.")
    progress: BootstrapProgressOut | None = None
    questions: list[BootstrapQuestionOut] = []
    previews: list[BootstrapRecordPreview] = []
    batches: list[BootstrapBatchOut] = []
    link_previews: list[BootstrapLinkPreview] = []
    entry_previews: list[BootstrapClientEntryPreview] = []
    people: list[BootstrapPersonOut] = []
    tasks: list[str] = []
    suggested_me: str | None = None
    created: BootstrapCreatedOut | None = None
    if row["phase"] == "staging":
        batches, skipped = await _batches(ctx, row["staged"])
        plan = await _plan(ctx, row, skipped)
        progress = BootstrapProgressOut(**vars(plan.progress))
        review.extend(plan.notes)
        questions = [
            BootstrapQuestionOut(
                id=q.id,
                type_label=_type_label(proposal, q.type_ref),
                name=q.name,
                other_name=q.other_name,
                existing_node_id=q.other_node,
                quote=q.span.quote,
            )
            for q in plan.resolution.questions[:100]
        ]
        included = {n.ref for n in proposal.node_types if n.include and n.existing_key}
        for cluster in sorted(
            plan.resolution.clusters.values(), key=lambda c: (c.type_ref, key(c.name))
        )[:_PREVIEW]:
            status: Literal["existing", "new", "waiting", "not_in_schema"]
            if cluster.type_ref not in included:
                status = "not_in_schema"
            elif cluster.key in plan.resolution.blocked:
                status = "waiting"
            elif cluster.existing is not None:
                status = "existing"
            else:
                status = "new"
            previews.append(
                BootstrapRecordPreview(
                    key=cluster.key,
                    notes=len(cluster.notes),
                    starts_on=cluster.starts_on,
                    name=cluster.name,
                    type_label=_type_label(proposal, cluster.type_ref),
                    status=status,
                    aliases=cluster.aliases,
                    values=len(cluster.values),
                    conflicts=cluster.conflicts,
                    node_id=cluster.existing.id if cluster.existing else None,
                )
            )
        link_previews = _link_previews(proposal, plan.resolution, [*local.links, *extracted.links])
        entry_previews = [
            BootstrapClientEntryPreview(
                title=e.title, text=e.text, claim_type=e.claim_type, quote=e.points[0].span.quote
            )
            for e in group_client_entries(extracted.client_entries)
        ]
        created = await created_counts(ctx, row["staged"])
    elif row["phase"] == "schema_review":
        # Everything found, before anything is written: one review of types and records.
        resolution = await preview_resolution(ctx, row, proposal)
        node_types = {t.key: t for t in (await _ontology(ctx))[0]}
        by_ref = {n.ref: n for n in proposal.node_types}
        for cluster in sorted(
            resolution.clusters.values(), key=lambda c: (c.type_ref, key(c.name))
        )[:_PREVIEW]:
            node = by_ref.get(cluster.type_ref)
            previews.append(
                BootstrapRecordPreview(
                    key=cluster.key,
                    notes=len(cluster.notes),
                    starts_on=cluster.starts_on,
                    name=cluster.name,
                    type_label=_type_label(proposal, cluster.type_ref),
                    status="not_in_schema"
                    if node is None or not node.include
                    else "existing"
                    if cluster.existing is not None
                    else "new",
                    aliases=cluster.aliases,
                    values=len(cluster.values),
                    conflicts=cluster.conflicts,
                    node_id=cluster.existing.id if cluster.existing else None,
                )
            )
            if node is not None and node.include and node.has_power_interest:
                people.append(BootstrapPersonOut(key=cluster.key, name=cluster.name))
        link_previews = _link_previews(proposal, resolution, [*local.links, *extracted.links])
        entry_previews = [
            BootstrapClientEntryPreview(
                title=e.title, text=e.text, claim_type=e.claim_type, quote=e.points[0].span.quote
            )
            for e in group_client_entries(extracted.client_entries)
        ]
        tasks = task_titles(proposal, resolution, node_types, row["filename"])
        me = (await get_workspace(ctx)).self_node
        if me is None and ctx.workspace_id is not None:
            async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
                mine = loose_key(
                    (await fetch_member(session, ctx.workspace_id, ctx.user_id)).display_name
                )
            suggested_me = next((p.key for p in people if loose_key(p.name) == mine), None)
    return BootstrapRunOut(
        **{name: row[name] for name in BootstrapRunSummary.model_fields},
        proposal=proposal,
        proposal_fingerprint=fingerprint(proposal),
        schema_changes=pending_changes(proposal),
        problems=check(proposal),
        questions=questions,
        records=previews,
        links=link_previews,
        client_entries=entry_previews,
        progress=progress,
        batches=batches,
        review=review,
        people=people[:200],
        suggested_me=suggested_me,
        tasks=tasks[:100],
        created=created,
        complete=not (row.get("create_state") or {}).get("pending", False),
    )


def _merge_edits(stored: SchemaProposal, submitted: SchemaProposal) -> SchemaProposal:
    """Take only editable fields from the submission; evidence and matches stay server-owned."""
    nodes = {n.ref: n for n in submitted.node_types}
    valid_refs = {n.ref for n in stored.node_types}
    for node in stored.node_types:
        edit = nodes.get(node.ref)
        if edit is None:
            continue
        node.label, node.description, node.include = edit.label, edit.description, edit.include
        if node.existing_key is None:
            node.has_power_interest = edit.has_power_interest
            node.is_event, node.is_milestone = edit.is_event, edit.is_milestone
            node.has_notes = edit.has_notes
            node.subtitle_ref = edit.subtitle_ref
            node.icon = edit.icon
        props = {p.ref: p for p in edit.properties}
        for prop in node.properties:
            change = props.get(prop.ref)
            if change is None:
                continue
            prop.label, prop.include = change.label, change.include
            if prop.existing_key is None:
                prop.datatype, prop.options = change.datatype, change.options
                prop.currency, prop.is_personal_data = change.currency, change.is_personal_data
    rels = {r.ref: r for r in submitted.relationship_types}
    for rel in stored.relationship_types:
        edit_rel = rels.get(rel.ref)
        if edit_rel is None:
            continue
        rel.include = edit_rel.include
        if rel.existing_key is None:
            rel.label, rel.forward_label = edit_rel.label, edit_rel.forward_label
            rel.inverse_label, rel.is_symmetric = edit_rel.inverse_label, edit_rel.is_symmetric
            if (
                not set(edit_rel.source_refs) <= valid_refs
                or not set(edit_rel.target_refs) <= valid_refs
            ):
                raise ValidationFailed("A relationship refers to an unknown node type.")
            rel.source_refs, rel.target_refs = edit_rel.source_refs, edit_rel.target_refs
    groups = {g.ref: g for g in submitted.groups}
    for group in stored.groups:
        edit_group = groups.get(group.ref)
        if edit_group is not None:
            group.name = edit_group.name[:80]
            group.orientation, group.include = edit_group.orientation, edit_group.include
    return stored


async def update_proposal(
    ctx: WorkspaceContext, run_id: UUID, body: BootstrapProposalIn
) -> BootstrapRunOut:
    await _member(ctx)
    row = await _row(ctx, run_id)
    if row["phase"] != "schema_review":
        raise ValidationFailed("The schema can be edited only while it is under review.")
    proposal = _merge_edits(SchemaProposal.model_validate(row["proposal"]), body.proposal)
    reconcile(proposal, *(await _ontology(ctx)))
    await _save(ctx, run_id, body.version, proposal=proposal.model_dump(mode="json"))
    return await get_run(ctx, run_id)


async def apply_schema(
    ctx: WorkspaceContext, run_id: UUID, body: BootstrapApplyIn
) -> BootstrapRunOut:
    role = await _member(ctx)
    row = await _row(ctx, run_id)
    if row["phase"] != "schema_review" or row["version"] != body.version:
        raise VersionConflict("The import changed. Refresh and try again.")
    proposal = SchemaProposal.model_validate(row["proposal"])
    if fingerprint(proposal) != body.fingerprint:
        raise VersionConflict("The schema changed. Review it again before applying.")
    problems = check(proposal)
    if problems:
        raise ValidationFailed(" ".join(problems[:5]), code="invalid_proposal")
    phase: Literal["extracting", "staging"] = "staging"
    if pending_changes(proposal):
        if role != "admin":
            raise ForbiddenAction("An administrator must apply the new types.")
        await dispatch(
            ctx,
            ApplySchema(run_id=run_id, version=body.version, proposal=proposal, next_phase=phase),
            handle_apply_schema,
        )
    else:
        reconcile(proposal, *(await _ontology(ctx)))
        await _save(
            ctx,
            run_id,
            body.version,
            proposal=proposal.model_dump(mode="json"),
            phase=phase,
            cursor=0,
        )
    return await get_run(ctx, run_id)


def _schema_hint(proposal: SchemaProposal) -> dict[str, Any]:
    labels = {n.ref: n.label for n in proposal.node_types}
    return {
        "node_types": [
            {
                "label": n.label,
                "kind": "event" if n.is_event else "milestone" if n.is_milestone else "record",
                "has_notes": n.has_notes,
                "properties": [p.label for p in n.properties if p.include],
            }
            for n in proposal.node_types
            if n.include
        ],
        "relationship_types": [
            {
                "label": r.forward_label,
                "from": [labels.get(x, x) for x in r.source_refs],
                "to": [labels.get(x, x) for x in r.target_refs],
            }
            for r in proposal.relationship_types
            if r.include
        ],
        "groups": [g.name for g in proposal.groups if g.include],
    }


def _mentions(text: str, name: str) -> bool:
    """The name appears in the text as whole words (not inside another word)."""
    wanted = key(name)
    if len(wanted) < 2:
        return False
    return re.search(rf"(?<!\w){re.escape(wanted)}(?!\w)", key(text)) is not None


_EVENT_STATUSES: Final = frozenset(("planned", "confirmed"))
_MILESTONE_STATUSES: Final = frozenset(("not_started", "in_progress", "at_risk", "achieved"))


def _record_date(
    section: str, offset: int, record: ExtractedRecord, node: NodeTypeProposal
) -> date | None:
    """An event's or milestone's date, kept only when its quoted line states that day."""
    if not (node.is_event or node.is_milestone) or not record.date or not record.date_quote:
        return None
    try:
        parsed = date.fromisoformat(record.date)
    except ValueError:
        return None
    span = locate(section, offset, record.date_quote, lambda line: str(parsed.year) in line)
    return parsed if span is not None and _states_date(span.quote, parsed) else None


_MONTHS: Final = (
    ("jan", "janv"),
    ("feb", "fév", "fev"),
    ("mar", "mär"),
    ("apr", "avr"),
    ("may", "mai"),
    ("jun", "juin"),
    ("jul", "juil"),
    ("aug", "août", "aou"),
    ("sep",),
    ("oct",),
    ("nov",),
    ("dec", "déc"),
)


def _states_date(line: str, day: date) -> bool:
    """The line states this year, month and day: as numbers or with an English or French
    month name (for example 2027-01-04, 04/01/2027, 4 January 2027, Jan 4, 2027)."""
    text = line.casefold()
    if str(day.year) not in text:
        return False
    d, m = rf"0?{day.day}", rf"0?{day.month}"
    numeric = (
        rf"{day.year}[-/.]{m}[-/.]{d}(?!\d)",
        rf"(?<!\d){d}[-/.]{m}[-/.]{day.year}",
        rf"(?<!\d){m}[-/.]{d}[-/.]{day.year}",
    )
    if any(re.search(pattern, text) for pattern in numeric):
        return True
    names = "|".join(re.escape(n) for n in _MONTHS[day.month - 1])
    return bool(
        re.search(rf"(?<!\d){d}(?:st|nd|rd|th|er)?\s+(?:{names})", text)
        or re.search(rf"(?:{names})[a-zé.]*\s+{d}(?!\d)", text)
    )


def _record_status(record: ExtractedRecord, node: NodeTypeProposal) -> str | None:
    allowed = _EVENT_STATUSES if node.is_event else _MILESTONE_STATUSES if node.is_milestone else ()
    return record.status if record.status in allowed else None


def _record_notes(
    section: str, offset: int, record: ExtractedRecord, node: NodeTypeProposal, out: Extraction
) -> list[NoteCandidate]:
    """Notes for types with notes on, each grounded in a quoted line of the section."""
    if not node.has_notes:
        out.excluded += len(record.notes)
        return []
    notes: list[NoteCandidate] = []
    for note in record.notes:
        span = locate(section, offset, note.quote)
        if span is None:
            out.excluded += 1
            continue
        notes.append(
            NoteCandidate(
                text=note.text,
                claim_type=note.claim_type,
                personal=note.personal,
                important=note.important,
                span=span,
            )
        )
    return notes


def verify_extraction(
    proposal: SchemaProposal, result: RecordExtraction, offset: int, section: str
) -> Extraction:
    """Keep only records, values and links that use the approved schema and quote the text."""
    out = Extraction()
    types = {key(n.label): n for n in proposal.node_types if n.include}
    types |= {key(singular(n.label)): n for n in proposal.node_types if n.include}
    groups = {key(g.name): g.ref for g in proposal.groups if g.include}
    rels: dict[str, str] = {}
    for rel in proposal.relationship_types:
        if rel.include:
            rels[key(rel.forward_label)] = rel.ref
            rels.setdefault(key(rel.label), rel.ref)
    for record in result.records:
        node = types.get(key(record.type)) or types.get(key(singular(record.type)))
        span = locate(
            section, offset, record.quote, lambda line, name=record.name: _mentions(line, name)
        )
        if node is None or span is None or not _mentions(span.quote, record.name):
            out.excluded += 1
            continue
        starts_on = _record_date(section, offset, record, node)
        props = {key(p.label): p for p in node.properties if p.include}
        values: list[RecordValue] = []
        for value in record.values:
            prop = props.get(key(value.property))
            quote = locate(
                section,
                offset,
                value.quote,
                lambda line, wanted=value.value: key(wanted) in key(line),
            )
            if prop is None or quote is None or key(value.value) not in key(quote.quote):
                out.excluded += 1
                continue
            values.append(RecordValue(property_ref=prop.ref, value=value.value))
        # Aliases, groups and descriptions must be read in the record's own quote; anything
        # else is the model's inference and is dropped.
        out.records.append(
            RecordCandidate(
                name=record.name,
                type_ref=node.ref,
                aliases=[
                    a
                    for a in record.aliases
                    if key(a) != key(record.name) and _mentions(span.quote, a)
                ][:10],
                description=record.description
                if record.description and record.description in span.quote
                else "",
                values=values[:60],
                groups=[
                    groups[key(g)]
                    for g in record.groups
                    if key(g) in groups and _mentions(span.quote, g)
                ][:20],
                span=span,
                starts_on=starts_on,
                status=_record_status(record, node),
                channel=record.channel if node.is_event else None,
                important=record.important and node.is_event,
                notes=_record_notes(section, offset, record, node, out),
            )
        )
    for link in result.links:
        rel_ref = rels.get(key(link.relationship))
        span = locate(
            section, offset, link.quote, lambda line, name=link.source: _mentions(line, name)
        )
        context = locate(section, offset, link.context_quote) if link.context_quote else None
        if rel_ref is None or span is None or (link.context_quote and context is None):
            out.excluded += 1
            continue
        named = key(span.quote) + " " + (key(context.quote) if context else "")
        if not _mentions(named, link.source) or not _mentions(named, link.target):
            out.excluded += 1
            continue
        out.links.append(
            LinkCandidate(
                source=link.source,
                relationship_ref=rel_ref,
                target=link.target,
                span=span,
                context=context,
            )
        )
    for entry in result.client_entries:
        span = locate(section, offset, entry.quote)
        if span is None:
            out.excluded += 1
            continue
        out.client_entries.append(
            ClientEntryCandidate(
                title=entry.title, text=entry.text, claim_type=entry.claim_type, span=span
            )
        )
    return out


def _already_found(proposal: SchemaProposal, found: Extraction) -> dict[str, Any]:
    types = {n.ref: n.label for n in proposal.node_types}
    rels = {r.ref: r.forward_label for r in proposal.relationship_types}
    return {
        "records": [{"name": r.name, "type": types.get(r.type_ref, "")} for r in found.records],
        "links": [
            {
                "source": li.source,
                "relationship": rels.get(li.relationship_ref, ""),
                "target": li.target,
            }
            for li in found.links
        ],
        "client_entries": [e.title for e in found.client_entries],
    }


def _merge_extractions(first: Extraction, second: Extraction) -> Extraction:
    """Add what the second reading found that the first did not."""
    names = {(key(r.name), r.type_ref) for r in first.records}
    links = {(key(li.source), li.relationship_ref, key(li.target)) for li in first.links}
    titles = {key(e.title) for e in first.client_entries}
    return Extraction(
        records=[
            *first.records,
            *(r for r in second.records if (key(r.name), r.type_ref) not in names),
        ],
        links=[
            *first.links,
            *(
                li
                for li in second.links
                if (key(li.source), li.relationship_ref, key(li.target)) not in links
            ),
        ],
        client_entries=[
            *first.client_entries,
            *(e for e in second.client_entries if key(e.title) not in titles),
        ][:50],
        excluded=first.excluded + second.excluded,
    )


async def advance(
    ctx: WorkspaceContext,
    run_id: UUID,
    body: BootstrapVersionIn,
    extractor: BootstrapExtractor | None,
) -> BootstrapRunOut:
    """Process the next section of a Claude run (schema scan, then record extraction).

    "Read the next section" is safe to repeat: a request for a step another request already
    took (a stale version, or one that loses the race to save) returns the current run
    instead of an error, so the browser simply continues from there.
    """
    await _member(ctx)
    row = await _row(ctx, run_id)
    if row["version"] != body.version:
        return await _out(ctx, row)
    try:
        return await _advance(ctx, run_id, body, extractor, row)
    except VersionConflict:
        return await get_run(ctx, run_id)


async def _advance(
    ctx: WorkspaceContext,
    run_id: UUID,
    body: BootstrapVersionIn,
    extractor: BootstrapExtractor | None,
    row: dict[str, Any],
) -> BootstrapRunOut:
    if row["phase"] not in ("scanning", "extracting"):
        return await _out(ctx, row)
    if extractor is None or row["method"] != "claude":
        raise ValidationFailed("Claude is not available for this import.")
    sections = prose_sections(row["document"])
    proposal = SchemaProposal.model_validate(row["proposal"])
    cursor: int = row["cursor"]
    instructions: str = row["instructions"]
    if row["phase"] == "scanning":
        if cursor < len(sections):
            offset, section = sections[cursor]
            known = [n.label for n in proposal.node_types][:60]
            scan = await extractor.scan_schema(section, {"node_types": known}, instructions)
            await _member(ctx)  # recheck membership after the outbound call
            proposal.notes = proposal.notes[:49]
            excluded = add_scan(proposal, scan, offset, section)
            if excluded:
                proposal.notes.append(
                    f"Section {cursor + 1}: {excluded} proposals had no verifiable quote."
                )
            cursor += 1
        if cursor >= len(sections):
            local = _EXTRACTION.validate_python(row["local_records"])
            if len(proposal.node_types) + len(proposal.relationship_types) > 1:
                merges = await extractor.consolidate(consolidation_input(proposal), instructions)
                await _member(ctx)
                apply_merges(proposal, merges, [local])
            tag_opportunities(proposal, local)
            merge_same_relationships(proposal, [local])
            suggest_icons(proposal)
            reconcile(proposal, *(await _ontology(ctx)))
            await _save(
                ctx,
                run_id,
                body.version,
                proposal=proposal.model_dump(mode="json"),
                local_records=local.model_dump(mode="json"),
                # Records are read against the proposed schema straight away; the importer
                # reviews types and records together once, before anything is written.
                phase="extracting",
                cursor=0,
            )
        else:
            await _save(
                ctx, run_id, body.version, proposal=proposal.model_dump(mode="json"), cursor=cursor
            )
        return await get_run(ctx, run_id)
    records = _EXTRACTION.validate_python(row["records"])
    if cursor < len(sections):
        offset, section = sections[cursor]
        hint = _schema_hint(proposal)
        # The workspace's channel names, so Claude picks one of them for an event (or none).
        hint["channels"] = [c.name for c in await list_channels(ctx) if not c.archived]
        found = verify_extraction(
            proposal,
            await extractor.extract_records(section, hint, None, instructions),
            offset,
            section,
        )
        # A second reading asks only for what the first one missed; one pass alone skips
        # records on dense pages and varies a lot from run to run. It is a bonus: when Claude
        # cannot give it in time, the section keeps the first reading instead of failing.
        try:
            async with timeout(SECOND_READING_SECONDS):
                second = await extractor.extract_records(
                    section, hint, _already_found(proposal, found), instructions
                )
            more = verify_extraction(proposal, second, offset, section)
        except (ProviderUnavailable, PilotLimitReached, TimeoutError):
            more = Extraction()
        await _member(ctx)
        found = _merge_extractions(found, more)
        records.records.extend(found.records)
        records.links.extend(found.links)
        records.client_entries = [*records.client_entries, *found.client_entries][:50]
        records.excluded += found.excluded
        cursor += 1
    await _save(
        ctx,
        run_id,
        body.version,
        records=records.model_dump(mode="json"),
        cursor=cursor,
        phase="schema_review" if cursor >= len(sections) else "extracting",
    )
    return await get_run(ctx, run_id)


async def decide(
    ctx: WorkspaceContext, run_id: UUID, body: BootstrapDecisionsIn
) -> BootstrapRunOut:
    await _member(ctx)
    row = await _row(ctx, run_id)
    decisions: dict[str, str] = {**row["decisions"], **body.decisions}
    if len(decisions) > 5000:
        raise ValidationFailed("Too many answers for one import.")
    await _save(ctx, run_id, body.version, decisions=decisions)
    return await get_run(ctx, run_id)


async def stage_next(
    ctx: WorkspaceContext, run_id: UUID, body: BootstrapVersionIn
) -> BootstrapStageOut:
    role = await _member(ctx)
    row = await _row(ctx, run_id)
    if row["version"] != body.version:
        raise VersionConflict("The import changed. Refresh and try again.")
    if row["phase"] != "staging":
        raise ValidationFailed("Apply the schema and finish reading the file first.")
    batches, skipped = await _batches(ctx, row["staged"])
    pending = next((b for b in batches if b.status == "draft"), None)
    if pending is not None:
        return BootstrapStageOut(
            run=await _out(ctx, row),
            change_set_id=pending.change_set_id,
            message="Review the open batch before staging the next one.",
        )
    plan = await _plan(ctx, row, skipped)
    if not plan.items:
        message = (
            "Answer the open questions to stage the remaining records."
            if plan.resolution.questions
            else "Everything from this file is in the graph or was declined."
        )
        return BootstrapStageOut(run=await _out(ctx, row), change_set_id=None, message=message)
    # A staged batch can still be declined: it only gives types to categories that have none yet
    # (made by the reviewed schema step). Other mismatches are refused when the batch is applied.
    await widen_categories(ctx, role, plan.items, unconfigured_only=True)
    number = len(row["staged"]) + 1
    staged = await dispatch(
        ctx.model_copy(update={"origin": "ai"}),
        Stage(
            body=StageIn(
                title=f"Import {row['filename']}"[:140] + f" · batch {number}",
                items=plan.items,
            ),
            source="capture_text",
            proposal_id=item_id(row["id"], f"batch:{number}"),
        ),
        handle_stage,
    )
    change_set_id: UUID = staged.value.id
    # A retried request replays the batch staged first; record only the keys of its own items.
    entry = {
        "change_set_id": str(change_set_id),
        "keys": {
            str(item.id): plan.keys[item.id] for item in staged.value.items if item.id in plan.keys
        },
    }
    await _save(ctx, run_id, body.version, staged=[*row["staged"], entry])
    return BootstrapStageOut(
        run=await get_run(ctx, run_id),
        change_set_id=change_set_id,
        message=f"Staged {len(plan.items)} changes for review.",
    )
