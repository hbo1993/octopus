"""Authorize and retrieve graph findings, then ground the provider's selection."""

import json
import re
from asyncio import timeout
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from octopus.modules.ai.fake import FakeProvider
from octopus.modules.ai.provider import (
    ChatRead,
    EntityRead,
    GraphToolCall,
    GraphToolFinal,
    LeadConnectionRead,
    LLMProvider,
    NoRead,
    OpportunityRead,
    PathRead,
    ReadPlan,
    WorkspaceRead,
)
from octopus.modules.ai.schemas import (
    Advice,
    AdviceAction,
    AdviceAlternative,
    AdviceUnknown,
    AnswerScope,
    AskIn,
    AskOut,
    ChatMessage,
    Citation,
    ConnectionView,
    Finding,
)
from octopus.modules.commands.bus import WorkspaceContext
from octopus.modules.graph import queries
from octopus.modules.graph.evidence import list_evidence
from octopus.modules.graph.opportunity_details import STAKEHOLDER_ROLES, get_opportunity
from octopus.modules.graph.schemas import (
    ClaimOut,
    ClaimRef,
    Distribution,
    NodeOut,
    NodeSummary,
    RelationshipOut,
)
from octopus.modules.graph.validity import as_of_certainty, to_columns
from octopus.modules.ontology.queries import list_node_types
from octopus.modules.ontology.schemas import NodeTypeOut
from octopus.modules.tasks.service import list_tasks
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.db import workspace_session
from octopus.platform.errors import DomainError, ForbiddenAction, NotFound
from octopus.platform.text import has_invalid_characters

MAX_FINDINGS = 6
TURN_TIMEOUT_SECONDS = 18
UNKNOWN_ENTITY = (
    "I couldn't identify a single active entity by that name or alias in this workspace."
)
UNSUPPORTED = (
    "I couldn't answer that from this workspace. Try asking who leads an entity, "
    "what is known about an entity, or how two entities are connected."
)
_ADVICE = re.compile(
    r"(?:what should we do next (?:for|on)|recommend next steps for) (.+?)\??",
    re.IGNORECASE,
)
_LOCAL = FakeProvider()
type ActiveProvider = Literal["fake", "anthropic", "local"]

_GRAPH_TOOL_ROUNDS = 3
_GRAPH_TOOL_CALLS = 6


class _GraphToolInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class _SearchNodesInput(_GraphToolInput):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    node_type: Annotated[str | None, Field(max_length=100)]


class _InspectNodeInput(_GraphToolInput):
    name: Annotated[str | None, Field(max_length=200)]
    view: Literal["overview", "attributes"]


class _FindConnectionInput(_GraphToolInput):
    from_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
    ]
    to_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _CountNodesInput(_GraphToolInput):
    node_type: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
    ]


class AiUnavailable(DomainError):
    type_ = "ai_unavailable"
    status = 503
    title = "Octopus AI is unavailable"


type ResolvedNode = NodeOut | NodeSummary


@dataclass
class Retrieved:
    findings: list[Finding] = field(default_factory=lambda: list[Finding]())
    distribution: Distribution = "standard"
    truncated: bool = False
    summary: str = UNSUPPORTED
    connection: ConnectionView | None = None
    local_only: bool = False
    direct_answer: bool = False

    def observe(self, claim: ClaimOut) -> None:
        if claim.effective_distribution == "internal_only":
            self.distribution = "internal_only"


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


async def _resolve(
    ctx: WorkspaceContext,
    evidence: Retrieved,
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
    for node in page.items:
        evidence.observe(node.claim)
    return page.items[0] if len(page.items) == 1 and page.items[0].lifecycle == "active" else None


async def _entity_read(
    ctx: WorkspaceContext,
    plan: EntityRead,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> UUID | None:
    if plan.relationship_label is not None and (
        len(plan.relationship_label) > 200 or has_invalid_characters(plan.relationship_label)
    ):
        return None
    entity = await _resolve(ctx, evidence, plan.name, focus)
    if entity is None:
        evidence.summary = UNKNOWN_ENTITY
        return None
    if plan.relationship_label is None:
        if entity.type.key == "opportunity":
            await _opportunity_overview(ctx, entity, evidence)
            return entity.id
        evidence.findings.append(
            Finding(
                statement=f"The graph records {entity.display_name} as {entity.type.label}.",
                citations=[_node_citation(entity)],
            )
        )
    ws = ctx.workspace_id
    if ws is None:
        raise NotFound()
    available = MAX_FINDINGS - len(evidence.findings)
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await session.execute(text(queries.TIMEOUT_SQL))
        relationships = await queries.incident_relationships(
            session,
            ws,
            entity.id,
            include_archived=False,
            as_of=today,
            current_limit=available + 1,
            relationship_label=plan.relationship_label,
            label_from_self=plan.outgoing_label,
        )
    for rel in relationships:
        evidence.observe(rel.claim)
        other = await queries.get_node(ctx, rel.other.id, stable_snapshot=True)
        evidence.observe(other.claim)
        if rel.context:
            context = await queries.get_node(ctx, rel.context.id, stable_snapshot=True)
            evidence.observe(context.claim)
    for rel in relationships[:available]:
        sentence = f"{entity.display_name} {rel.label} {rel.other.display_name}"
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
    evidence.summary = (
        ""
        if evidence.findings
        else "The workspace graph has no matching relationship in this view. The answer is unknown."
    )
    if plan.relationship_label is None:
        return entity.id
    matches = {rel.other.id for rel in relationships}
    return next(iter(matches)) if len(matches) == 1 and not evidence.truncated else None


async def _path_read(
    ctx: WorkspaceContext,
    plan: PathRead,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> None:
    first = await _resolve(ctx, evidence, plan.from_name, focus)
    second = await _resolve(ctx, evidence, plan.to_name, None)
    if first is None or second is None or first.id == second.id:
        evidence.summary = (
            "I couldn't identify two distinct active entities. Try their full names or aliases."
        )
        return
    await _connection(ctx, first.id, second.id, evidence, today)


async def _connection(
    ctx: WorkspaceContext, first: UUID, second: UUID, evidence: Retrieved, today: date
) -> None:
    result = await queries.find_paths(ctx, first, second, limit=1, as_of=today)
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
    for node_id in path.node_ids:
        node = await queries.get_node(ctx, node_id, stable_snapshot=True)
        evidence.observe(node.claim)
    async with workspace_session(ws, ctx.user_id, stable_snapshot=True) as session:
        await session.execute(text(queries.TIMEOUT_SQL))
        relationships = [
            await queries.fetch_relationship(session, ws, key) for key in path.relationship_ids
        ]
    for rel in relationships:
        evidence.observe(rel.claim)
    certainty = [as_of_certainty(to_columns(rel.validity), today) for rel in relationships]
    if any(rel.lifecycle != "active" for rel in relationships) or None in certainty:
        evidence.summary = "The graph changed during the search. Try the question again."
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
    evidence.connection = ConnectionView(from_id=first, to_id=second, as_of=today)
    evidence.summary = ""


async def _lead_connection(
    ctx: WorkspaceContext,
    plan: LeadConnectionRead,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> None:
    lead = await _entity_read(ctx, EntityRead(plan.project, "leads"), evidence, focus, today)
    if lead is None:
        if evidence.findings:
            evidence.summary = (
                "I found more than one recorded lead. Name a lead to check a connection."
            )
        return
    destination = await _resolve(ctx, evidence, plan.destination, None)
    if destination is None:
        evidence.summary = "I couldn't identify the connection target."
    elif destination.id == lead:
        evidence.summary = "The named connection target is the recorded lead."
    elif len(evidence.findings) + 4 <= MAX_FINDINGS:
        await _connection(ctx, lead, destination.id, evidence, today)
    else:
        evidence.summary = "Ask about the connection in a separate question."


async def _opportunity_read(
    ctx: WorkspaceContext, plan: OpportunityRead, evidence: Retrieved, focus: ResolvedNode | None
) -> UUID | None:
    entity = await _resolve_opportunity(ctx, evidence, plan.name, focus)
    if entity is None:
        evidence.summary = (
            "I couldn't identify an active opportunity. Select one or use its full name."
        )
        return None
    opportunity = await get_opportunity(ctx, entity.id)
    label = "pain" if plan.field == "identify_pain" else plan.field.replace("_", " ")
    evidence.summary = f"No {label} is recorded for {entity.display_name}."
    citation = _node_citation(entity)
    if plan.field in ("champion", "economic_buyer"):
        stakeholders = (
            opportunity.champion if plan.field == "champion" else opportunity.economic_buyer
        )
        evidence.truncated = len(stakeholders) > MAX_FINDINGS
        for stakeholder in stakeholders[:MAX_FINDINGS]:
            node = await queries.get_node(ctx, stakeholder.id, stable_snapshot=True)
            if node.lifecycle != "active":
                continue
            evidence.observe(node.claim)
            evidence.findings.append(
                Finding(
                    statement=(
                        f"{node.display_name} is a recorded {label} for {entity.display_name}."
                    ),
                    citations=[citation, _node_citation(node)],
                )
            )
        if len(stakeholders) == 1 and evidence.findings:
            return stakeholders[0].id
    else:
        note = getattr(opportunity.notes, plan.field)
        if note:
            evidence.findings.append(
                Finding(
                    statement=f"{label.capitalize()} for {entity.display_name}: {note}",
                    citations=[citation],
                )
            )
    return entity.id


async def _resolve_opportunity(
    ctx: WorkspaceContext, evidence: Retrieved, name: str | None, focus: ResolvedNode | None
) -> ResolvedNode | None:
    entity = await _resolve(ctx, evidence, name, focus, type_key="opportunity")
    if entity is not None or name is None:
        return entity
    bare_name = re.sub(r"^the ", "", name, flags=re.IGNORECASE)
    bare_name = re.sub(r"^opportunity | opportunity$", "", bare_name, flags=re.IGNORECASE)
    if bare_name != name:
        return await _resolve(ctx, evidence, bare_name.strip('"“”'), focus, type_key="opportunity")
    return None


async def _opportunity_overview(
    ctx: WorkspaceContext, entity: ResolvedNode, evidence: Retrieved
) -> None:
    evidence.local_only = True
    evidence.summary = entity.display_name
    opportunity = await get_opportunity(ctx, entity.id)
    source = _node_citation(entity)
    for field_name, value in opportunity.notes.model_dump().items():
        if value:
            label = (
                "Identified pain"
                if field_name == "identify_pain"
                else field_name.replace("_", " ").capitalize()
            )
            evidence.findings.append(Finding(statement=f"{label}: {value}", citations=[source]))
    for role in STAKEHOLDER_ROLES:
        people = getattr(opportunity, role)
        if not people:
            continue
        citations = [source]
        for person in people[:MAX_FINDINGS]:
            node = await queries.get_node(ctx, person.id, stable_snapshot=True)
            evidence.observe(node.claim)
            citations.append(_node_citation(node))
        label = "Champions" if role == "champion" else "Economic buyers"
        names = ", ".join(person.display_name for person in people[:MAX_FINDINGS])
        evidence.findings.append(Finding(statement=f"{label}: {names}", citations=citations))
        evidence.truncated |= len(people) > MAX_FINDINGS
    if not evidence.findings:
        evidence.findings.append(
            Finding(
                statement="No MEDPICC notes, champions, or economic buyers are recorded yet.",
                citations=[source],
            )
        )


async def _workspace_read(
    ctx: WorkspaceContext, plan: WorkspaceRead, evidence: Retrieved, focus: ResolvedNode | None
) -> UUID | None:
    if plan.kind == "count":
        await _count_node_type(ctx, plan.name, evidence)
        return None
    if plan.kind in {"tasks", "evidence"}:
        evidence.local_only = True

    if plan.kind == "opportunities":
        page = await queries.list_nodes(
            ctx,
            type_key="opportunity",
            q=None,
            include_archived=False,
            limit=MAX_FINDINGS,
            cursor=None,
            stable_snapshot=True,
        )
        for node in page.items:
            evidence.observe(node.claim)
            evidence.findings.append(
                Finding(statement=node.display_name, citations=[_node_citation(node)])
            )
        evidence.summary = (
            "Active opportunities" if page.items else "No active opportunities are recorded."
        )
        evidence.truncated = page.next_cursor is not None
        return None

    if plan.kind == "opportunity":
        opportunity = await _resolve_opportunity(ctx, evidence, plan.name, focus)
        if opportunity is None:
            evidence.summary = (
                "I couldn't identify an active opportunity. Select one or use its full name."
            )
            return None
        await _opportunity_overview(ctx, opportunity, evidence)
        return opportunity.id

    entity = None
    if plan.use_focus:
        if plan.name and re.search(r"^opportunity | opportunity$", plan.name, flags=re.IGNORECASE):
            entity = await _resolve_opportunity(ctx, evidence, plan.name, focus)
        else:
            entity = await _resolve(ctx, evidence, plan.name, focus)
        if entity is None:
            evidence.summary = (
                "Select a graph entity or enter its full name to look up its records."
            )
            return None

    if plan.kind == "tasks":
        await _read_tasks(ctx, evidence, entity)
    elif entity and plan.kind == "evidence":
        attached = await list_evidence(ctx, ClaimRef(kind="node", id=entity.id))
        evidence.truncated = attached.truncated or len(attached.items) > MAX_FINDINGS
        evidence.summary = f"Evidence for {entity.display_name}"
        if not attached.items:
            evidence.summary = f"No evidence is attached to {entity.display_name}."
        for item in attached.items[:MAX_FINDINGS]:
            label = item.title or item.source_type.replace("_", " ").capitalize()
            target = item.target.property_key or "entity"
            when = f", observed {item.observed_on}" if item.observed_on else ""
            evidence.findings.append(
                Finding(
                    statement=f"{label} ({target}, {item.target.lifecycle}{when})",
                    citations=[_node_citation(entity)],
                )
            )
            if item.distribution == "internal_only":
                evidence.distribution = "internal_only"
    elif entity and plan.kind == "attributes":
        node = await queries.get_node(ctx, entity.id, stable_snapshot=True)
        evidence.summary = f"Attributes for {node.display_name}"
        for key, attribute in list(node.properties.items())[:MAX_FINDINGS]:
            evidence.observe(attribute.claim)
            value = attribute.value if attribute.state == "value" else attribute.state.capitalize()
            evidence.findings.append(
                Finding(
                    statement=f"{key.replace('_', ' ').capitalize()}: {value}",
                    citations=[_node_citation(node)],
                )
            )
        evidence.truncated = len(node.properties) > MAX_FINDINGS
        if not node.properties:
            evidence.summary = f"No attribute values are recorded for {node.display_name}."
    return entity.id if entity else None


async def _count_node_type(ctx: WorkspaceContext, name: str | None, evidence: Retrieved) -> None:
    if name is None or not name.strip():
        evidence.summary = "Name a node type to count its active records."
        return
    requested = name.strip().casefold()
    matches = await _match_node_types(ctx, requested)
    if len(matches) != 1:
        evidence.summary = f"I couldn't identify one active node type named {name.strip()}."
        return

    node_type = matches[0]
    count = await queries.count_nodes(ctx, type_key=node_type.key)
    evidence.direct_answer = True
    # Aggregates may include Internal Only records; keep the result local and conservatively
    # classify it so a later stage cannot send it outside the workspace.
    evidence.distribution = "internal_only"
    evidence.summary = (
        f"There are no active {node_type.label} records."
        if count == 0
        else f"There {'is' if count == 1 else 'are'} {count} active "
        f"{node_type.label} {'record' if count == 1 else 'records'}."
    )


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


async def _run_graph_tool(
    ctx: WorkspaceContext,
    call: GraphToolCall,
    evidence: Retrieved,
    focus: ResolvedNode | None,
    today: date,
) -> dict[str, object]:
    start = len(evidence.findings)
    try:
        if call.name == "search_nodes":
            tool = _SearchNodesInput.model_validate(call.input)
            if has_invalid_characters(tool.query):
                return {"error": "The search query contains unsupported characters."}
            type_key = None
            if tool.node_type:
                matches = await _match_node_types(ctx, tool.node_type.strip().casefold())
                if len(matches) != 1:
                    return {
                        "facts": [],
                        "message": f"No unique active node type named {tool.node_type}.",
                    }
                type_key = matches[0].key
            available = min(MAX_FINDINGS - len(evidence.findings), 4)
            if available <= 0:
                return {"error": "The finding limit has been reached."}
            page = await queries.list_nodes(
                ctx,
                type_key=type_key,
                q=tool.query,
                include_archived=False,
                limit=available,
                cursor=None,
                match_exact=False,
                stable_snapshot=True,
            )
            for node in page.items:
                evidence.observe(node.claim)
                evidence.findings.append(
                    Finding(
                        statement=f"{node.display_name} is a {node.type.label}.",
                        citations=[_node_citation(node)],
                    )
                )
            evidence.truncated |= page.next_cursor is not None
            evidence.summary = (
                "Matching active entities."
                if page.items
                else f"No active entities matched {tool.query.strip()}."
            )
        elif call.name == "inspect_node":
            tool = _InspectNodeInput.model_validate(call.input)
            if tool.view == "overview":
                await _entity_read(ctx, EntityRead(tool.name), evidence, focus, today)
            else:
                await _workspace_read(
                    ctx,
                    WorkspaceRead("attributes", tool.name, use_focus=True),
                    evidence,
                    focus,
                )
        elif call.name == "find_connection":
            tool = _FindConnectionInput.model_validate(call.input)
            await _path_read(ctx, PathRead(tool.from_name, tool.to_name), evidence, focus, today)
        elif call.name == "count_nodes":
            tool = _CountNodesInput.model_validate(call.input)
            await _count_node_type(ctx, tool.node_type, evidence)
        else:
            return {"error": "That read tool is not available."}
    except ValidationError:
        return {"error": "The read tool input was invalid."}

    return {
        "facts": [
            {"index": index, "statement": finding.statement}
            for index, finding in enumerate(evidence.findings[start:], start=start)
        ],
        "message": evidence.summary[:500],
        "truncated": evidence.truncated,
    }


async def answer_graph_conversation(
    ctx: WorkspaceContext,
    question: str,
    provider: LLMProvider,
    *,
    focus_node_id: UUID | None = None,
    history: Sequence[dict[str, str]] = (),
    allow_chat_response: bool = False,
) -> AskOut | ChatMessage:
    workspace = await get_workspace(ctx)
    if workspace.data_flag != "synthetic":
        raise ForbiddenAction("Claude chat is available in synthetic workspaces only.")
    focus = None
    evidence = Retrieved()
    if focus_node_id is not None:
        focus = await queries.get_node(ctx, focus_node_id, stable_snapshot=True)
        if focus.lifecycle != "active":
            raise NotFound()
        evidence.observe(focus.claim)
    scope = AnswerScope(
        workspace_id=workspace.id,
        workspace_name=workspace.name,
        focus_node_id=focus.id if focus else None,
        focus_name=focus.display_name if focus else None,
    )
    messages: list[dict[str, object]] = [
        {"role": turn["role"], "content": turn["content"]} for turn in history
    ]
    messages.append({"role": "user", "content": question[:1000]})
    tool_calls = 0
    final: GraphToolFinal | None = None
    local_only = evidence.distribution == "internal_only"

    for _ in range(_GRAPH_TOOL_ROUNDS + 1):
        turn = await provider.graph_tool_turn(messages)
        if turn.final is not None:
            final = turn.final
            break
        if not turn.calls:
            raise AiUnavailable("Claude returned neither a response nor a graph read.")
        messages.append({"role": "assistant", "content": list(turn.assistant_content)})
        results: list[dict[str, object]] = []
        for call in turn.calls:
            if tool_calls >= _GRAPH_TOOL_CALLS:
                results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": call.id,
                        "is_error": True,
                        "content": "The bounded graph-read limit has been reached.",
                    }
                )
                continue
            tool_calls += 1
            result = await _run_graph_tool(ctx, call, evidence, focus, datetime.now(UTC).date())
            results.append(
                {
                    "type": "tool_result",
                    "tool_use_id": call.id,
                    "is_error": "error" in result,
                    "content": json.dumps(result, ensure_ascii=True),
                }
            )
            local_only |= evidence.local_only or evidence.distribution == "internal_only"
        if local_only:
            break
        messages.append({"role": "user", "content": results})
    else:
        final = None

    if local_only:
        final = GraphToolFinal(kind="answer", indexes=range(len(evidence.findings)))
    if final is None:
        raise AiUnavailable("Claude reached the graph-read limit. Try a narrower question.")
    if final.kind == "chat":
        if tool_calls:
            raise AiUnavailable("Claude returned an ungrounded response after reading the graph.")
        if allow_chat_response:
            return ChatMessage(message=final.message or "Hello!")
        final = GraphToolFinal(kind="answer")

    indexes = list(final.indexes)
    valid_indexes = (
        len(indexes) <= len(evidence.findings)
        and all(type(index) is int and 0 <= index < len(evidence.findings) for index in indexes)
        and len(set(indexes)) == len(indexes)
    )
    findings = [evidence.findings[index] for index in indexes] if valid_indexes else []
    summary = evidence.summary
    if evidence.findings and not findings:
        summary = "I couldn't support an answer with cited graph data."
    advice_prompt = _ADVICE.fullmatch(" ".join(question.split()))
    advice = _recommend(findings) if advice_prompt and findings else None
    await _require_synthetic(ctx)
    return AskOut(
        scope=scope,
        kind=(
            "advice" if advice else "answer" if findings or evidence.direct_answer else "unknown"
        ),
        summary=summary,
        findings=findings,
        distribution=evidence.distribution,
        truncated=evidence.truncated,
        connection=evidence.connection if findings else None,
        advice=advice,
        provider="local" if local_only else "anthropic",
    )


async def _read_tasks(
    ctx: WorkspaceContext, evidence: Retrieved, entity: ResolvedNode | None
) -> None:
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
        citations = []
        if subject and subject.lifecycle == "active":
            evidence.observe(subject.claim)
            citations.append(_node_citation(subject))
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


def _path_step(rel: RelationshipOut, start: UUID) -> str:
    if rel.source.id == start:
        return f"{rel.source.display_name} {rel.label_from_source} {rel.target.display_name}"
    return f"{rel.target.display_name} {rel.label_from_target} {rel.source.display_name}"


def _recommend(findings: list[Finding]) -> Advice:
    support = next(
        (finding for finding in findings if finding.citations[0].kind == "relationship"),
        findings[0],
    )
    return Advice(
        actions=[
            AdviceAction(
                action="Confirm who owns the next decision and record that owner in the graph.",
                rationale=support.statement,
                preconditions=[
                    "Confirm the current validity and verification of the cited claim.",
                    "Ask the team to identify the decision or deliverable that needs an owner.",
                ],
                citations=support.citations,
            )
        ],
        assumptions=["The team wants a practical next step based on the current graph."],
        unknowns=[
            AdviceUnknown(
                question="Who has authority to make the next decision?",
                resolution="Ask the engagement team and capture the documented decision right.",
            )
        ],
        alternatives=[
            AdviceAlternative(
                option="Collect a current decision log before assigning any follow-up.",
                tradeoff="This improves the evidence and takes more time.",
            )
        ],
        would_change_if=[
            "The cited responsibility changed or the team identifies a documented decision owner."
        ],
    )


async def answer_question(
    ctx: WorkspaceContext,
    request: AskIn,
    provider: LLMProvider,
    mode: ActiveProvider = "fake",
    *,
    use_model_interpretation: bool = False,
    read_plan: ReadPlan | None = None,
) -> AskOut:
    try:
        async with timeout(TURN_TIMEOUT_SECONDS):
            return await _answer(
                ctx,
                request,
                provider,
                mode,
                use_model_interpretation=use_model_interpretation,
                read_plan=read_plan,
            )
    except TimeoutError:
        raise AiUnavailable("Octopus AI could not finish this question in time.") from None
    except queries.TraversalTimeout:
        raise AiUnavailable("Octopus AI could not finish searching the graph in time.") from None
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":
            raise AiUnavailable(
                "Octopus AI could not finish searching the graph in time."
            ) from None
        raise


async def _answer(
    ctx: WorkspaceContext,
    request: AskIn,
    provider: LLMProvider,
    mode: ActiveProvider,
    *,
    use_model_interpretation: bool,
    read_plan: ReadPlan | None,
) -> AskOut:
    workspace = await get_workspace(ctx)
    if workspace.data_flag != "synthetic":
        raise ForbiddenAction("This Q&A preview is available in synthetic workspaces.")

    evidence = Retrieved(distribution="internal_only" if request.internal_only else "standard")
    focus = None
    if request.focus_node_id is not None:
        focus = await queries.get_node(ctx, request.focus_node_id, stable_snapshot=True)
        if focus.lifecycle != "active":
            raise NotFound()
        evidence.observe(focus.claim)
    scope = AnswerScope(
        workspace_id=workspace.id,
        workspace_name=workspace.name,
        focus_node_id=focus.id if focus else None,
        focus_name=focus.display_name if focus else None,
    )

    if evidence.distribution == "internal_only" and mode == "anthropic":
        provider, mode = _LOCAL, "local"

    advice_prompt = _ADVICE.fullmatch(" ".join(request.question.split()))
    if read_plan is not None:
        plan = read_plan
    elif advice_prompt:
        target = advice_prompt[1].strip()
        plan = EntityRead(
            None
            if target.casefold() in {"this entity", "this project", "the selection"}
            else target
        )
    elif mode == "anthropic" and use_model_interpretation:
        plan = await provider.interpret_question(request.question, has_focus=focus is not None)
    elif mode == "anthropic":
        # Resolve the intent locally so unresolved questions and their text stay in Octopus.
        plan = await _LOCAL.plan(request.question, has_focus=focus is not None)
    else:
        plan = await provider.plan(request.question, has_focus=focus is not None)
    today = datetime.now(UTC).date()
    follow_up_node_id = None
    if isinstance(plan, EntityRead):
        follow_up_node_id = await _entity_read(ctx, plan, evidence, focus, today)
    elif isinstance(plan, PathRead):
        await _path_read(ctx, plan, evidence, focus, today)
    elif isinstance(plan, LeadConnectionRead):
        await _lead_connection(ctx, plan, evidence, focus, today)
    elif isinstance(plan, OpportunityRead):
        follow_up_node_id = await _opportunity_read(ctx, plan, evidence, focus)
        if evidence.findings:
            evidence.summary = ""

    elif isinstance(plan, WorkspaceRead):
        follow_up_node_id = await _workspace_read(ctx, plan, evidence, focus)
    elif isinstance(plan, ChatRead):
        plan = NoRead()

    findings: list[Finding] = []
    summary = evidence.summary
    # Workspace detail reads can contain free text, so render them locally.
    if mode == "anthropic" and (
        evidence.distribution == "internal_only"
        or not evidence.findings
        or isinstance(plan, OpportunityRead)
        or evidence.local_only
    ):
        provider, mode = _LOCAL, "local"
    if evidence.findings:
        question = request.question
        if mode == "anthropic":
            await _require_synthetic(ctx)
        if mode == "anthropic" and use_model_interpretation:
            grounded = await provider.answer_from_findings(
                question, tuple(finding.model_copy(deep=True) for finding in evidence.findings)
            )
            indexes = grounded.indexes
        else:
            if mode == "anthropic":
                question = (
                    "Select the steps of the connection in their original order."
                    if evidence.connection
                    else "Select the recorded claims that help answer the selected graph question."
                )
            indexes = await provider.select_findings(
                question, tuple(finding.model_copy(deep=True) for finding in evidence.findings)
            )
        if (
            len(indexes) <= len(evidence.findings)
            and all(type(index) is int and 0 <= index < len(evidence.findings) for index in indexes)
            and len(set(indexes)) == len(indexes)
        ):
            findings = [evidence.findings[index] for index in indexes]
        if evidence.connection and list(indexes) != list(range(len(evidence.findings))):
            findings = []
        if not findings:
            summary = "I couldn't support an answer with cited graph data."
    decline = isinstance(plan, NoRead) and plan.decline
    if decline:
        summary = (
            "I can show documented roles and relationships. "
            "Personal assessments are outside this Q&A preview."
        )

    # Keep a synthetic-only, current member check at the point of response release.
    await _require_synthetic(ctx)
    advice = _recommend(findings) if advice_prompt and findings else None
    return AskOut(
        scope=scope,
        kind=(
            "advice"
            if advice
            else "answer"
            if findings or evidence.direct_answer
            else "decline"
            if decline
            else "unknown"
        ),
        summary=summary,
        findings=findings,
        distribution=evidence.distribution,
        truncated=evidence.truncated,
        connection=evidence.connection if findings else None,
        advice=advice,
        provider=mode,
        follow_up_node_id=follow_up_node_id if findings else None,
    )


async def _require_synthetic(ctx: WorkspaceContext) -> None:
    if (await get_workspace(ctx)).data_flag != "synthetic":
        raise ForbiddenAction("This Q&A preview is available in synthetic workspaces.")
