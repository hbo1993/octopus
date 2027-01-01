"""Read tools for Octopilot: typed, workspace-scoped graph reads that return cited findings."""

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from difflib import SequenceMatcher
from typing import Annotated, Final, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text

from octopus.modules.ai.schemas import Citation, ConnectionView, Finding
from octopus.modules.client.service import list_entries
from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph import queries
from octopus.modules.graph.channels import list_channels
from octopus.modules.graph.groups import list_group_categories, list_groups
from octopus.modules.graph.milestones import milestone_events
from octopus.modules.graph.opportunity_details import STAKEHOLDER_ROLES, get_opportunity
from octopus.modules.graph.schemas import ClaimOut, NodeOut, NodeSummary, RelationshipOut
from octopus.modules.graph.validity import as_of_certainty, to_columns
from octopus.modules.notes.service import NoteOut, node_notes
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.ontology.schemas import NodeTypeOut, PropertyDefOut
from octopus.modules.tasks.service import list_tasks
from octopus.platform.db import workspace_session
from octopus.platform.errors import DomainError, NotFound, ValidationFailed
from octopus.platform.text import has_invalid_characters

MAX_FINDINGS = 12
UNKNOWN_ENTITY = (
    "I couldn't identify a single active entity by that name or alias in this workspace. "
    "Try search_nodes to find the exact name."
)

type ResolvedNode = NodeOut | NodeSummary


class AiUnavailable(DomainError):
    type_ = "ai_unavailable"
    status = 503
    title = "Octopilot is unavailable"


@dataclass
class Retrieved:
    findings: list[Finding] = field(default_factory=lambda: list[Finding]())
    truncated: bool = False
    summary: str = ""
    connection: ConnectionView | None = None
    # Longer plain text that is not a citable fact (the workspace schema).
    details: str = ""


class _ToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _SearchNodesInput(_ToolInput):
    query: Name
    node_type: Annotated[str | None, Field(max_length=100)] = None


class _InspectNodeInput(_ToolInput):
    name: Annotated[str | None, Field(max_length=200)] = None
    view: Literal["overview", "attributes"] = "overview"


class _FindConnectionInput(_ToolInput):
    from_name: Name
    to_name: Name


class _CountNodesInput(_ToolInput):
    node_type: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]


class _ListTasksInput(_ToolInput):
    related_name: Annotated[str | None, Field(max_length=200)] = None


class _GetOpportunityInput(_ToolInput):
    name: Annotated[str | None, Field(max_length=200)] = None


class _DescribeSchemaInput(_ToolInput):
    node_type: Annotated[str | None, Field(max_length=100)] = None


def _plain(text: str) -> str:
    return re.sub(r"[^0-9a-z]+", " ", text.casefold()).strip()


def closest_names[T](
    requested: str, choices: list[T], names: "Callable[[T], list[str]]"
) -> list[T]:
    """Choices the user's words name: exact (case, spacing, plural, punctuation ignored) first,
    else the one clearly closest name ("Government Entity Ontology" for "Government Organisation
    Ontology", "URL field" for "URL"). Several results mean it is ambiguous."""
    wanted = _plain(requested)
    if not wanted:
        return []

    def forms(name: str) -> set[str]:
        plain = _plain(name)
        return {plain, f"{plain}s", plain.removesuffix("s")}

    exact = [c for c in choices if any(wanted in forms(n) for n in names(c))]
    if exact:
        return exact
    trimmed = re.sub(r"\b(field|attribute|property|type|entity|record)s?\b", "", wanted).strip()
    if trimmed and trimmed != wanted:
        exact = [c for c in choices if any(trimmed in forms(n) for n in names(c))]
        if exact:
            return exact
    words = set((trimmed or wanted).split())
    covering = [c for c in choices if any(words <= set(_plain(n).split()) for n in names(c))]
    if covering:
        return covering
    scored = sorted(
        (
            (max(SequenceMatcher(None, trimmed or wanted, _plain(n)).ratio() for n in names(c)), i)
            for i, c in enumerate(choices)
            if names(c)
        ),
        reverse=True,
    )
    if not scored or scored[0][0] < 0.72:
        return []
    if len(scored) > 1 and scored[0][0] - scored[1][0] < 0.08:
        return [choices[i] for score, i in scored if scored[0][0] - score < 0.08]
    return [choices[scored[0][1]]]


def _object(properties: dict[str, object], required: list[str]) -> dict[str, object]:
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": properties,
        "required": required,
    }


_NAME = {"type": "string", "minLength": 1, "maxLength": 200}
READ_TOOLS: list[dict[str, object]] = [
    {
        "name": "search_nodes",
        "description": (
            "Search active graph entities by name or alias; optionally filter by a configured "
            "node type. Use it to find exact names."
        ),
        "input_schema": _object(
            {"query": _NAME, "node_type": {"type": "string", "maxLength": 100}}, ["query"]
        ),
    },
    {
        "name": "inspect_node",
        "description": (
            "Read one entity's type and relationships (overview) or its configured attributes. "
            "Omit name to use the entity the user selected."
        ),
        "input_schema": _object(
            {"name": _NAME, "view": {"type": "string", "enum": ["overview", "attributes"]}}, []
        ),
    },
    {
        "name": "find_connection",
        "description": "Find a bounded, cited path between two active entities.",
        "input_schema": _object({"from_name": _NAME, "to_name": _NAME}, ["from_name", "to_name"]),
    },
    {
        "name": "count_nodes",
        "description": "Count active records of one configured node type in the workspace.",
        "input_schema": _object(
            {"node_type": {"type": "string", "minLength": 1, "maxLength": 100}}, ["node_type"]
        ),
    },
    {
        "name": "list_tasks",
        "description": "List workspace tasks, optionally only those related to one entity.",
        "input_schema": _object({"related_name": _NAME}, []),
    },
    {
        "name": "get_client_context",
        "description": (
            "Read the workspace's client entries: engagement-wide information in sections such "
            "as Engagement overview, Goals and priorities, Ways of working, Risks and "
            "constraints, with each entry's title, author, date and claim type."
        ),
        "input_schema": _object(
            {"title": {"type": "string", "minLength": 1, "maxLength": 120}}, []
        ),
    },
    {
        "name": "get_opportunity",
        "description": (
            "Read an opportunity's MEDPICC notes, champions and economic buyers. Omit name to "
            "use the selected opportunity."
        ),
        "input_schema": _object({"name": _NAME}, []),
    },
    {
        "name": "describe_schema",
        "description": (
            "Read the workspace's configured entity types with their fields (label, kind, "
            "choices, required), relationship types, group categories and event channels. Call "
            "it before creating records or setting attributes, and map the user's words to these "
            "exact names yourself. Give node_type to read one type in detail."
        ),
        "input_schema": _object({"node_type": {"type": "string", "maxLength": 100}}, []),
    },
]


def _node_citation(node: ResolvedNode) -> Citation:
    return Citation(
        id=node.id,
        kind="node",
        label=node.display_name,
        focus_node_id=node.id,
        claim_type=node.claim.claim_type,
        verification=node.claim.verification,
    )


def _relationship_citation(id: UUID, focus: UUID, sentence: str, claim: ClaimOut) -> Citation:
    return Citation(
        id=id,
        kind="relationship",
        label=sentence,
        focus_node_id=focus,
        claim_type=claim.claim_type,
        verification=claim.verification,
    )


_NO_ID: Final = UUID(int=0)  # a key no channel has


def event_phrase(status: str | None, starts_on: date | None, channel: str | None = None) -> str:
    """How an event reads in evidence: a planned event is a plan, never something that happened.
    With a channel it reads as that interaction, e.g. "a confirmed email on 2026-12-03"."""
    when = f" on {starts_on.isoformat()}" if starts_on else ""
    what = " ".join(channel.split()).lower() if channel else "event"
    if status == "planned":
        return f"a planned {what}{when} (it has not happened yet)"
    if status == "confirmed":
        return f"a confirmed {what}{when} (it took place)"
    return ""


async def channel_names(ctx: WorkspaceContext) -> dict[UUID, str]:
    """Every event channel of the workspace by ID (archived ones too: events keep them)."""
    return {c.id: c.name for c in await list_channels(ctx)}


async def _resolve(
    ctx: WorkspaceContext,
    name: str | None,
    focus: ResolvedNode | None,
    *,
    type_key: str | None = None,
) -> ResolvedNode | None:
    if name is None:
        return focus if type_key is None or (focus and focus.type.key == type_key) else None
    if not name.strip() or len(name) > 200 or has_invalid_characters(name):
        return None
    page = await queries.list_nodes(
        ctx,
        type_key=type_key,
        q=name,
        include_archived=False,
        limit=2,
        cursor=None,
        match_exact=True,
        stable_snapshot=True,
    )
    return page.items[0] if len(page.items) == 1 and page.items[0].lifecycle == "active" else None


MILESTONE_STATUS_TEXT = {
    "not_started": "not started",
    "in_progress": "in progress",
    "at_risk": "at risk",
    "achieved": "achieved",
}


async def _milestone_progress(
    ctx: WorkspaceContext, ws: UUID, entity: ResolvedNode, evidence: Retrieved
) -> None:
    """Status as people set it, then progress from linked events, each cited as planned or
    confirmed. Progress never implies the status."""
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        linked = (await milestone_events(session, ws, [entity.id]))[entity.id]
    status = MILESTONE_STATUS_TEXT.get(entity.milestone_status or "", "not started")
    target = f", target date {entity.starts_on.isoformat()}" if entity.starts_on else ""
    confirmed = [e for e in linked if e.event_status == "confirmed"]
    planned = [e for e in linked if e.event_status == "planned"]
    evidence.findings.append(
        Finding(
            statement=f"{entity.display_name} is a milestone with status {status} (set by a "
            f"person){target}. Linked events: {len(confirmed)} confirmed and {len(planned)} "
            "planned; this progress does not change the status.",
            citations=[_node_citation(entity)],
        )
    )
    for e in [*confirmed, *planned][:MAX_FINDINGS]:
        evidence.findings.append(
            Finding(
                statement=f"{e.display_name} contributes to {entity.display_name}: it is "
                f"{event_phrase(e.event_status, e.starts_on)}.",
                citations=[
                    Citation(
                        id=e.id,
                        kind="node",
                        label=e.display_name,
                        focus_node_id=e.id,
                        claim_type=e.claim_type,
                        verification=e.verification,
                    )
                ],
            )
        )


MAX_NOTES = 5


def _note_finding(entity: ResolvedNode, note: NoteOut) -> Finding:
    """A note as evidence: its author, date and claim type travel with the text."""
    author = note.author.display_name if note.author else "a former member"
    day = note.created_at.date().isoformat()
    kind = note.claim_type + (", personal information" if note.personal else "")
    return Finding(
        statement=f"Note on {entity.display_name} by {author} on {day} ({kind}): {note.body}",
        citations=[
            Citation(
                id=entity.id,
                kind="node",
                label=f"Note by {author}, {day}",
                focus_node_id=entity.id,
                claim_type=note.claim_type,
                verification="unverified",
            )
        ],
    )


async def _entity_overview(
    ctx: WorkspaceContext,
    name: str | None,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> None:
    entity = await _resolve(ctx, name, focus)
    if entity is None:
        evidence.summary = UNKNOWN_ENTITY
        return
    if entity.type.key == "opportunity":
        await _opportunity_overview(ctx, entity, evidence)
        return
    channels = await channel_names(ctx)
    event = event_phrase(
        entity.event_status, entity.starts_on, channels.get(entity.event_channel_id or _NO_ID)
    )
    evidence.findings.append(
        Finding(
            statement=f"The graph records {entity.display_name} as {entity.type.label}"
            + (f", {event}." if event else "."),
            citations=[_node_citation(entity)],
        )
    )
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    if entity.milestone_status is not None:
        await _milestone_progress(ctx, ws, entity, evidence)
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        notes = await node_notes(session, ws, entity.id, limit=MAX_NOTES)
    evidence.findings.extend(_note_finding(entity, note) for note in notes)
    available = max(0, MAX_FINDINGS - len(evidence.findings))
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await session.execute(text(queries.TIMEOUT_SQL))
        relationships = await queries.incident_relationships(
            session,
            ws,
            entity.id,
            include_archived=False,
            as_of=today,
            current_limit=available + 1,
            relationship_label=None,
            label_from_self=False,
        )
    for rel in relationships[:available]:
        sentence = f"{entity.display_name} {rel.label} {rel.other.display_name}"
        if other_event := event_phrase(
            rel.other.event_status,
            rel.other.starts_on,
            channels.get(rel.other.event_channel_id or _NO_ID),
        ):
            sentence += f" ({rel.other.display_name} is {other_event})"
        if rel.context:
            sentence += f" (context: {rel.context.display_name})"
        if rel.as_of_certainty == "possible":
            sentence += " (validity dates uncertain)"
        evidence.findings.append(
            Finding(
                statement=sentence,
                citations=[_relationship_citation(rel.id, entity.id, sentence, rel.claim)],
            )
        )
    evidence.truncated = len(relationships) > available
    if not relationships:
        evidence.summary = "No relationships are recorded in the current view."


async def _path_read(
    ctx: WorkspaceContext,
    from_name: str,
    to_name: str,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> None:
    first = await _resolve(ctx, from_name, focus)
    second = await _resolve(ctx, to_name, None)
    if first is None or second is None or first.id == second.id:
        evidence.summary = (
            "I couldn't identify two distinct active entities. Try their full names or aliases."
        )
        return
    result = await queries.find_paths(ctx, first.id, second.id, limit=1, as_of=today)
    evidence.truncated |= result.truncated
    if not result.paths:
        evidence.summary = (
            "I couldn't find a connection within four relationships. The connection is unknown."
        )
        return
    path = result.paths[0]
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await session.execute(text(queries.TIMEOUT_SQL))
        relationships = [
            await queries.fetch_relationship(session, ws, key) for key in path.relationship_ids
        ]
    certainty = [as_of_certainty(to_columns(rel.validity), today) for rel in relationships]
    if any(rel.lifecycle != "active" for rel in relationships) or None in certainty:
        evidence.summary = "The graph changed during the search. Try again."
        return
    for index, rel in enumerate(relationships):
        current_id = path.node_ids[index]
        sentence = _path_step(rel, current_id)
        if certainty[index] == "possible":
            sentence += " (validity dates uncertain)"
        evidence.findings.append(
            Finding(
                statement=sentence,
                citations=[_relationship_citation(rel.id, current_id, sentence, rel.claim)],
            )
        )
    evidence.connection = ConnectionView(from_id=first.id, to_id=second.id, as_of=today)


def _path_step(rel: RelationshipOut, start: UUID) -> str:
    if rel.source.id == start:
        return f"{rel.source.display_name} {rel.label_from_source} {rel.target.display_name}"
    return f"{rel.target.display_name} {rel.label_from_target} {rel.source.display_name}"


async def _opportunity_overview(
    ctx: WorkspaceContext, entity: ResolvedNode, evidence: Retrieved
) -> None:
    opportunity = await get_opportunity(ctx, entity.id)
    source = _node_citation(entity)
    for field_name, value in opportunity.notes.model_dump().items():
        if value:
            label = (
                "Identified pain"
                if field_name == "identify_pain"
                else field_name.replace("_", " ").capitalize()
            )
            evidence.findings.append(
                Finding(statement=f"{entity.display_name} {label}: {value}", citations=[source])
            )
    for role in STAKEHOLDER_ROLES:
        people = getattr(opportunity, role)
        if not people:
            continue
        citations = [source]
        for person in people[:MAX_FINDINGS]:
            node = await queries.get_node(ctx, person.id, stable_snapshot=True)
            citations.append(_node_citation(node))
        label = "Champions" if role == "champion" else "Economic buyers"
        names = ", ".join(person.display_name for person in people[:MAX_FINDINGS])
        evidence.findings.append(
            Finding(statement=f"{entity.display_name} {label}: {names}", citations=citations)
        )
        evidence.truncated |= len(people) > MAX_FINDINGS
    if not evidence.findings:
        evidence.summary = (
            f"No MEDPICC notes, champions, or economic buyers are recorded for "
            f"{entity.display_name} yet."
        )


async def _attributes_read(
    ctx: WorkspaceContext, name: str | None, evidence: Retrieved, focus: ResolvedNode | None
) -> None:
    entity = await _resolve(ctx, name, focus)
    if entity is None:
        evidence.summary = UNKNOWN_ENTITY
        return
    node = await queries.get_node(ctx, entity.id, stable_snapshot=True)
    for key, attribute in list(node.properties.items())[:MAX_FINDINGS]:
        value = attribute.value if attribute.state == "value" else attribute.state.capitalize()
        evidence.findings.append(
            Finding(
                statement=f"{node.display_name} {key.replace('_', ' ')}: {value}",
                citations=[_node_citation(node)],
            )
        )
    evidence.truncated = len(node.properties) > MAX_FINDINGS
    if not node.properties:
        evidence.summary = f"No attribute values are recorded for {node.display_name}."


async def _match_node_types(ctx: WorkspaceContext, requested: str) -> list[NodeTypeOut]:
    node_types = await list_node_types(ctx, include_archived=False)
    return [
        node_type
        for node_type in node_types
        if requested
        in {
            node_type.key.casefold(),
            node_type.label.casefold(),
            f"{node_type.label.casefold()}s",
        }
    ]


_KINDS = {
    "short_text": "short text",
    "long_text": "long text",
    "text_list": "list of short texts, one per line",
    "number": "number",
    "percentage": "percentage",
    "boolean": "yes/no",
    "date": "date YYYY-MM-DD",
    "url": "web address",
    "money": 'money as JSON {"amount": "10.00", "currency": "EUR"}',
    "date_range": "date range YYYY-MM-DD to YYYY-MM-DD",
    "multi_select": "one or more of the choices, comma-separated",
    "single_select": "one of the choices",
    "user_ref": "workspace member, set by people only",
}


def _field_line(prop: PropertyDefOut) -> str:
    kind = _KINDS.get(prop.datatype, prop.datatype.replace("_", " "))
    choices = [o.label for o in prop.options if not o.deprecated]
    if choices:
        kind += ": " + ", ".join(choices[:30])
    notes = []
    if prop.required_for_complete:
        notes.append("required")
    if prop.is_temporal:
        notes.append("history kept, set by people only")
    return f"{prop.label} ({kind}{'; ' + '; '.join(notes) if notes else ''})"


def _type_line(node_type: NodeTypeOut, detailed: bool) -> str:
    kinds = [
        label
        for flag, label in (
            (node_type.is_person, "built-in Person"),
            (node_type.is_event, "built-in Event: use create_event"),
            (node_type.is_milestone, "built-in Milestone: use create_milestone"),
            (node_type.key == "opportunity", "built-in Opportunity: use create_opportunity"),
            (node_type.has_notes, "notes on"),
            (node_type.has_power_interest, "power & interest"),
        )
        if flag
    ]
    head = f"{node_type.label}{' [' + '; '.join(kinds) + ']' if kinds else ''}"
    fields = [_field_line(p) for p in node_type.properties]
    if detailed and node_type.description:
        head += f" - {node_type.description[:200]}"
    return f"{head}. Name is the record's title. Fields: " + ("; ".join(fields) or "none")


async def _describe_schema(
    ctx: WorkspaceContext, tool: _DescribeSchemaInput, evidence: Retrieved
) -> None:
    node_types = await list_node_types(ctx, include_archived=False)
    chosen = node_types
    if tool.node_type:
        chosen = closest_names(tool.node_type, node_types, lambda t: [t.label, t.key])
        if not chosen:
            evidence.summary = (
                f"No entity type matches {tool.node_type.strip()}. Entity types: "
                + ", ".join(t.label for t in node_types)
            )[:500]
            return
    ids = {t.id for t in chosen}
    lines = ["Entity types:"]
    lines += [f"- {_type_line(t, len(chosen) == 1)}" for t in chosen]
    relationship_types = [
        r
        for r in await list_relationship_types(ctx, include_archived=False)
        if len(chosen) == len(node_types)
        or r.source_types is None
        or r.target_types is None
        or ids & {e.id for e in [*r.source_types, *r.target_types]}
    ]
    if relationship_types:
        lines.append("Relationship types (from -> to):")
        for r in relationship_types:
            ends = [
                "any type" if e is None else "/".join(x.label for x in e)
                for e in (r.source_types, r.target_types)
            ]
            lines.append(
                f"- {r.forward_label} ({ends[0]} -> {ends[1]}; reverse: {r.inverse_label})"
            )
    categories = await list_group_categories(ctx)
    values = await list_groups(ctx)
    for category in categories:
        if category.built_in == "power_interest":
            continue
        applies = [t.label for t in node_types if t.id in category.node_type_ids]
        names = [v.name for v in values if v.category_id == category.id]
        lines.append(
            f"Group category {category.name} (for {', '.join(applies) or 'no type'}): "
            + (", ".join(names[:40]) or "no values yet")
        )
    channels = [c.name for c in await list_channels(ctx) if not c.archived]
    if channels:
        lines.append("Event channels: " + ", ".join(channels))
    evidence.details = "\n".join(lines)[:12000]
    evidence.truncated = len("\n".join(lines)) > 12000
    evidence.summary = "The workspace schema is in details."


async def _count_node_type(ctx: WorkspaceContext, name: str, evidence: Retrieved) -> None:
    matches = await _match_node_types(ctx, name.strip().casefold())
    if len(matches) != 1:
        evidence.summary = f"I couldn't identify one active node type named {name.strip()}."
        return
    node_type = matches[0]
    count = await queries.count_nodes(ctx, type_key=node_type.key)
    evidence.summary = (
        f"There are no active {node_type.label} records."
        if count == 0
        else f"There {'is' if count == 1 else 'are'} {count} active "
        f"{node_type.label} {'record' if count == 1 else 'records'}."
    )


async def _search_nodes(
    ctx: WorkspaceContext, tool: _SearchNodesInput, evidence: Retrieved
) -> None:
    if has_invalid_characters(tool.query):
        raise ValidationFailed("The search query contains unsupported characters.")
    type_key = None
    if tool.node_type:
        matches = await _match_node_types(ctx, tool.node_type.strip().casefold())
        if len(matches) != 1:
            evidence.summary = f"No unique active node type named {tool.node_type}."
            return
        type_key = matches[0].key
    page = await queries.list_nodes(
        ctx,
        type_key=type_key,
        q=tool.query,
        include_archived=False,
        limit=8,
        cursor=None,
        match_exact=False,
        stable_snapshot=True,
    )
    channels = await channel_names(ctx) if any(n.event_channel_id for n in page.items) else {}
    for node in page.items:
        channel = channels.get(node.event_channel_id or _NO_ID)
        evidence.findings.append(
            Finding(
                statement=f"{node.display_name} is "
                + (
                    f"{event_phrase(node.event_status, node.starts_on, channel)}."
                    if node.event_status
                    else f"a {node.type.label}."
                ),
                citations=[_node_citation(node)],
            )
        )
    needle = tool.query.strip().casefold()
    ws = ctx.workspace_id
    if ws is not None and needle:
        async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
            for node in page.items:
                for note in await node_notes(session, ws, node.id, limit=MAX_NOTES):
                    if len(evidence.findings) >= MAX_FINDINGS:
                        break
                    if needle in note.body.casefold():
                        evidence.findings.append(_note_finding(node, note))
    evidence.truncated = page.next_cursor is not None
    if not page.items:
        evidence.summary = f"No active entities matched {tool.query.strip()}."


async def _read_tasks(ctx: WorkspaceContext, tool: _ListTasksInput, evidence: Retrieved) -> None:
    entity = None
    if tool.related_name is not None:
        entity = await _resolve(ctx, tool.related_name, None)
        if entity is None:
            evidence.summary = UNKNOWN_ENTITY
            return
    tasks = await list_tasks(
        ctx, related_node_id=entity.id if entity else None, limit=MAX_FINDINGS + 1
    )
    evidence.truncated = len(tasks) > MAX_FINDINGS
    suffix = f" for {entity.display_name}" if entity else " in this workspace"
    evidence.summary = f"Tasks{suffix}" if tasks else f"No tasks are recorded{suffix}."
    for task in tasks[:MAX_FINDINGS]:
        subject = entity
        if subject is None and task.related_node_id:
            subject = await queries.get_node(ctx, task.related_node_id, stable_snapshot=True)
        citations = [_node_citation(subject)] if subject and subject.lifecycle == "active" else []
        details = [task.status.replace("_", " ")]
        if task.assignee_name:
            details.append(f"assigned to {task.assignee_name}")
        if task.due_on:
            details.append(f"due {task.due_on}")
        if entity is None and task.related_node_name:
            details.append(f"linked to {task.related_node_name}")
        evidence.findings.append(
            Finding(statement=f"{task.title} ({', '.join(details)})", citations=citations)
        )


MAX_CLIENT_ENTRIES = MAX_FINDINGS
MAX_CLIENT_TEXT = 2000


class _ClientContextInput(_ToolInput):
    title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
        | None
    ) = None


async def _client_context(ctx: WorkspaceContext, title: str | None, evidence: Retrieved) -> None:
    """Client entries as evidence (ADR-0022), each cited by its title and author. With a title,
    only the entries with that title, so one beyond the first page can be read."""
    entries = await list_entries(ctx)
    if title is not None:
        entries = [e for e in entries if e.title.casefold() == title.casefold()]
    if not entries:
        evidence.summary = (
            "No client entry has that title."
            if title
            else "This workspace has no client entries yet."
        )
        return
    for entry in entries[:MAX_CLIENT_ENTRIES]:
        author = entry.author.display_name if entry.author else "a former member"
        day = entry.updated_at.date().isoformat()
        body = entry.body
        if len(body) > MAX_CLIENT_TEXT:
            body = body[:MAX_CLIENT_TEXT] + " […] (shortened; too long to rewrite here)"
            evidence.truncated = True
        evidence.findings.append(
            Finding(
                statement=(
                    f"Client entry “{entry.title}” by {author}, last edited {day} "
                    f"({entry.claim_type}): {body}"
                ),
                citations=[
                    Citation(
                        id=entry.id,
                        kind="client_entry",
                        label=f"{entry.title}, by {author}",
                        claim_type=entry.claim_type,
                        verification="unverified",
                    )
                ],
            )
        )
    if len(entries) > MAX_CLIENT_ENTRIES:
        evidence.truncated = True
        evidence.summary = (
            f"Showing the first {MAX_CLIENT_ENTRIES} of {len(entries)} entries; "
            "read another by its title."
        )


async def run_read_tool(
    ctx: WorkspaceContext, name: str, arguments: dict[str, object], focus: ResolvedNode | None
) -> Retrieved:
    """Run one typed read. Raises pydantic ValidationError or DomainError on bad input."""
    evidence = Retrieved()
    today = datetime.now(UTC).date()
    if name == "search_nodes":
        await _search_nodes(ctx, _SearchNodesInput.model_validate(arguments), evidence)
    elif name == "inspect_node":
        tool = _InspectNodeInput.model_validate(arguments)
        if tool.view == "overview":
            await _entity_overview(ctx, tool.name, evidence, focus, today)
        else:
            await _attributes_read(ctx, tool.name, evidence, focus)
    elif name == "find_connection":
        tool = _FindConnectionInput.model_validate(arguments)
        await _path_read(ctx, tool.from_name, tool.to_name, evidence, focus, today)
    elif name == "count_nodes":
        await _count_node_type(ctx, _CountNodesInput.model_validate(arguments).node_type, evidence)
    elif name == "list_tasks":
        await _read_tasks(ctx, _ListTasksInput.model_validate(arguments), evidence)
    elif name == "get_client_context":
        await _client_context(ctx, _ClientContextInput.model_validate(arguments).title, evidence)
    elif name == "describe_schema":
        await _describe_schema(ctx, _DescribeSchemaInput.model_validate(arguments), evidence)
    elif name == "get_opportunity":
        tool = _GetOpportunityInput.model_validate(arguments)
        entity = await _resolve(ctx, tool.name, focus, type_key="opportunity")
        if entity is None:
            evidence.summary = "I couldn't identify one active opportunity. Use its exact name."
        else:
            await _opportunity_overview(ctx, entity, evidence)
    else:
        raise ValidationFailed("That tool is not available.")
    return evidence
