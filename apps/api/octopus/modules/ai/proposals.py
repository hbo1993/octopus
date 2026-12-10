"""Convert bounded synthetic requests and note decisions into reviewable Change Sets."""

import re
from hashlib import sha256
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import ValidationError

from octopus.modules.ai.schemas import DraftIn, ProposalReceipt
from octopus.modules.changesets.schemas import (
    AddNode,
    AddRelationship,
    ChangeItem,
    ExistingNode,
    NodeDraft,
    RenameNode,
    SourceSpan,
    StageIn,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.queries import list_nodes
from octopus.modules.graph.schemas import ClaimIn
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed
from octopus.platform.text import has_invalid_characters

_CREATE = re.compile(r"(?:create|add) (?:an? )?(.+?) named (.+)", re.IGNORECASE)
_RENAME = re.compile(r"rename (.+?) to (.+)", re.IGNORECASE)
_CONNECT = re.compile(r"connect (.+?) to (.+?) with (.+)", re.IGNORECASE)
_DECISION = re.compile(r"decision\s*:\s*", re.IGNORECASE)
_MAX_NOTE_ITEMS = 10
_REQUEST_HELP = (
    "Try a single clear instruction such as Create a Person named Delivery Lead, "
    "Rename Demo PM to Programme Lead, or Connect Demo PM to Service Operations with Leads."
)


def _trim(text: str) -> str:
    return text.strip().strip('"“”').strip()


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


async def _node(ctx: WorkspaceContext, name: str) -> ExistingNode:
    name = _trim(name)
    if not name or len(name) > 200:
        raise ValidationFailed("Give an existing entity's full name or alias.")
    result = await list_nodes(
        ctx,
        type_key=None,
        q=name,
        include_archived=False,
        limit=2,
        cursor=None,
        match_exact=True,
    )
    if len(result.items) != 1 or result.items[0].lifecycle != "active":
        raise ValidationFailed(
            "The request must identify one active entity by its full name or alias.",
            code="ambiguous_entity",
        )
    node = result.items[0]
    return ExistingNode(kind="node", id=node.id, version=node.version)


async def _parse(
    ctx: WorkspaceContext,
    command: str,
    item_id: UUID,
    span: SourceSpan | None,
) -> ChangeItem | None:
    if not command or command.endswith("?") or has_invalid_characters(command):
        return None
    claim = ClaimIn(claim_type="proposal") if span else None
    rationale = "Decision recorded in the supplied note." if span else "Requested for review."

    if create := _CREATE.fullmatch(command):
        found = [
            record
            for record in await list_node_types(ctx, False)
            if _key(create[1]) in (_key(record.label), _key(record.key))
        ]
        if len(found) != 1:
            raise ValidationFailed("Choose one configured entity type.", code="ambiguous_ontology")
        return AddNode(
            id=item_id,
            action="create_node",
            rationale=rationale,
            source_span=span,
            node=NodeDraft(
                node_type_key=found[0].key, display_name=_trim(create[2]), mode="draft", claim=claim
            ),
        )

    if rename := _RENAME.fullmatch(command):
        return RenameNode(
            id=item_id,
            action="rename_node",
            rationale=rationale,
            source_span=span,
            node=await _node(ctx, rename[1]),
            display_name=_trim(rename[2]),
        )

    if connect := _CONNECT.fullmatch(command):
        found = [
            record
            for record in await list_relationship_types(ctx, False)
            if _key(connect[3])
            in (_key(record.label), _key(record.key), _key(record.forward_label))
        ]
        if len(found) != 1:
            raise ValidationFailed(
                "Choose one configured relationship type.",
                code="ambiguous_ontology",
            )
        return AddRelationship(
            id=item_id,
            action="create_relationship",
            rationale=rationale,
            source_span=span,
            relationship_type_key=found[0].key,
            source=await _node(ctx, connect[1]),
            target=await _node(ctx, connect[2]),
            claim=claim,
        )
    return None


def _note_spans(note: str) -> list[tuple[str, SourceSpan]]:
    items: list[tuple[str, SourceSpan]] = []
    mark = 0
    for line in note.splitlines(keepends=True):
        quote = line.strip()
        decision = _DECISION.match(quote)
        if decision and len(quote) <= 1000 and not has_invalid_characters(quote):
            start = mark + len(line) - len(line.lstrip())
            items.append(
                (
                    quote[decision.end() :],
                    SourceSpan(
                        start=start, end=start + len(quote), quote=note[start : start + len(quote)]
                    ),
                )
            )
        mark += len(line)
    return items


async def stage_request(
    ctx: WorkspaceContext,
    body: DraftIn,
    *,
    capture: bool,
) -> ProposalReceipt:
    workspace = await get_workspace(ctx)
    if workspace.data_flag != "synthetic" or workspace.role not in ("admin", "editor"):
        raise ForbiddenAction()
    if not body.request.strip() or (not capture and len(body.request) > 1000):
        raise ValidationFailed("Give a request of up to 1,000 characters or a note of up to 8,000.")

    source: Literal["capture_text", "ai_command"] = "capture_text" if capture else "ai_command"
    digest = sha256(body.request.encode()).hexdigest()
    proposal_id = uuid5(
        NAMESPACE_URL,
        f"octopus/{workspace.id}/{ctx.user_id}/{source}/{body.request_id}/{body.internal_only}/{digest}",
    )
    notes = _note_spans(body.request) if capture else []
    if len(notes) > _MAX_NOTE_ITEMS:
        raise ValidationFailed(f"Use up to {_MAX_NOTE_ITEMS} decision lines in one note.")
    line_count = sum(bool(line.strip()) for line in body.request.splitlines()) if capture else 0
    try:
        existing = await get_change_set(ctx, proposal_id)
    except NotFound:
        pass
    else:
        if existing.proposed_by != ctx.user_id or existing.source != source:
            raise NotFound()
        return ProposalReceipt(
            change_set_id=existing.id,
            distribution=existing.distribution,
            ignored_lines=max(
                0, line_count - sum(item.source_span is not None for item in existing.items)
            ),
        )

    commands: list[tuple[str, SourceSpan | None]] = (
        [(command, span) for command, span in notes] if capture else [(body.request.strip(), None)]
    )
    items: list[ChangeItem] = []
    for index, (command, span) in enumerate(commands):
        try:
            item = await _parse(ctx, command, uuid5(proposal_id, str(index)), span)
        except ValidationError:
            raise ValidationFailed("A proposed name or type is invalid.") from None
        if item is not None:
            items.append(item)
    if not items:
        message = (
            "I found no supported decisions. Start an action line with Decision:. " + _REQUEST_HELP
            if capture
            else _REQUEST_HELP
        )
        raise ValidationFailed(message, code="unsupported_request")
    command = Stage(
        body=StageIn(
            title="Meeting-note decisions" if capture else "Octopus AI graph request",
            items=items,
            distribution="internal_only" if body.internal_only else "standard",
        ),
        source=source,
        proposal_id=proposal_id,
    )
    result = await dispatch(ctx.model_copy(update={"origin": "ai"}), command, handle_stage)
    return ProposalReceipt(
        change_set_id=result.value.id,
        distribution=result.value.distribution,
        ignored_lines=max(0, line_count - len(items)),
    )
