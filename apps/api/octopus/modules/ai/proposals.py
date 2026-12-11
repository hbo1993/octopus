"""Convert bounded synthetic requests and note decisions into reviewable Change Sets."""

import re
from bisect import bisect_right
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
    SetRole,
    SourceSpan,
    StageIn,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.queries import list_nodes
from octopus.modules.graph.schemas import ClaimIn
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.ontology.schemas import RelationshipTypeOut
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed
from octopus.platform.text import has_invalid_characters

_CREATE = re.compile(r"(?:create|add) (?:an? )?(.+?) named (.+)", re.IGNORECASE)
_RENAME = re.compile(r"rename (.+?) to (.+)", re.IGNORECASE)
_CONNECT = re.compile(r"connect (.+?) to (.+?) with (.+)", re.IGNORECASE)
_SET_ROLE = re.compile(r"(?:change|set|update) (.+?)[\u2019']s role to (.+)", re.IGNORECASE)
_CHAT_REQUEST = re.compile(r"(?:(?:can|could|would|will) you )?(?:please )?", re.IGNORECASE)
_DECISION = re.compile(r"decision\s*:\s*", re.IGNORECASE)
_ROLE_NOTE = re.compile(
    r"(.+?) (?:is now (?:the|an?)|has taken (?:on )?the role of|"
    r"prend le rôle de|occupe désormais le poste de) (.+)",
    re.IGNORECASE,
)
_SENTENCE = re.compile(r".+?(?:[.!?](?=\s|$)|$)")
_BULLET = re.compile(r"^(?:[-*•]|\d+[.)])\s+")
_MAX_NOTE_ITEMS = 10
_REQUEST_HELP = (
    "Try a single clear instruction such as Create a Person named Delivery Lead, "
    "Rename Demo PM to Programme Lead, or Connect Demo PM to Service Operations with Leads."
)


def _trim(text: str) -> str:
    return text.strip().strip('"“”').strip()


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


def explicit_chat_change(message: str) -> str | None:
    if re.search(r"[\r\n]|[.!?]\s+\S", message):
        return None
    prefix = _CHAT_REQUEST.match(message)
    assert prefix is not None
    if message.endswith("?") and not prefix.group():
        return None
    command = message[prefix.end() :].rstrip(".!?")
    if any(pattern.fullmatch(command) for pattern in (_CREATE, _RENAME, _CONNECT, _SET_ROLE)):
        return command
    return None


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

    if role := _SET_ROLE.fullmatch(command):
        return SetRole(
            id=item_id,
            action="set_node_role",
            node=await _node(ctx, role[1]),
            role=_trim(role[2]),
            rationale=rationale,
            source_span=span,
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


async def _parse_note_statement(
    ctx: WorkspaceContext,
    statement: str,
    item_id: UUID,
    span: SourceSpan,
    types: list[RelationshipTypeOut],
) -> ChangeItem | None:
    if statement.endswith("?"):
        return None
    statement = statement.rstrip(".!")
    if role := _ROLE_NOTE.fullmatch(statement):
        return SetRole(
            id=item_id,
            action="set_node_role",
            node=await _node(ctx, role[1]),
            role=_trim(role[2]),
            source_span=span,
        )
    # Match an exact configured label between two explicit entity names. Prefixes such as
    # "consider whether" or "X may" cannot resolve as an entity name. No guessed direction.
    matches: list[tuple[RelationshipTypeOut, str, str]] = []
    for kind in types:
        label = r"\s+".join(re.escape(part) for part in kind.forward_label.split())
        pattern = rf"(.+?)\s+(?:now\s+|désormais\s+)?{label}\s+(.+)"
        if relation := re.fullmatch(pattern, statement, re.IGNORECASE):
            matches.append((kind, relation[1], relation[2]))
    if len(matches) != 1:
        return None
    kind, name, target = matches[0]
    return AddRelationship(
        id=item_id,
        action="create_relationship",
        relationship_type_key=kind.key,
        source=await _node(ctx, name),
        target=await _node(ctx, target),
        source_span=span,
        claim=ClaimIn(claim_type="observation"),
    )


def _note_spans(note: str) -> tuple[list[tuple[str, SourceSpan, bool]], list[int]]:
    items: list[tuple[str, SourceSpan, bool]] = []
    nonempty_lines: list[int] = []
    mark = 0
    for line in note.splitlines(keepends=True):
        stripped = line.strip()
        if stripped:
            nonempty_lines.append(mark)
        if stripped and not has_invalid_characters(stripped):
            offset = mark + len(line) - len(line.lstrip())
            if _DECISION.match(stripped):
                segments = [(0, stripped)]
            else:
                bullet = _BULLET.match(stripped)
                skip = bullet.end() if bullet else 0
                segments = [
                    (skip + part.start(), part[0]) for part in _SENTENCE.finditer(stripped[skip:])
                ]
            for index, segment in segments:
                quote = segment.strip()
                if not quote or len(quote) > 1000:
                    continue
                start = offset + index + len(segment) - len(segment.lstrip())
                span = SourceSpan(start=start, end=start + len(quote), quote=quote)
                decision = _DECISION.match(quote)
                items.append((quote[decision.end() :] if decision else quote, span, bool(decision)))
        mark += len(line)
    return items, nonempty_lines


def _ignored_lines(items: list[ChangeItem], nonempty_lines: list[int]) -> int:
    represented = {
        bisect_right(nonempty_lines, item.source_span.start)
        for item in items
        if item.source_span is not None
    }
    return len(nonempty_lines) - len(represented)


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
    notes, nonempty_lines = _note_spans(body.request) if capture else ([], [])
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
            ignored_lines=_ignored_lines(existing.items, nonempty_lines),
        )

    commands: list[tuple[str, SourceSpan | None, bool]] = (
        [(command, span, explicit) for command, span, explicit in notes]
        if capture
        else [(body.request.strip(), None, True)]
    )
    types = (
        await list_relationship_types(ctx, False)
        if any(not explicit for _, _, explicit in notes)
        else []
    )
    items: list[ChangeItem] = []
    for index, (command, span, explicit) in enumerate(commands):
        item_id = uuid5(proposal_id, str(index))
        try:
            if explicit or span is None:
                item = await _parse(ctx, command, item_id, span)
            else:
                item = await _parse_note_statement(ctx, command, item_id, span, types)
        except ValidationError:
            if not explicit:
                continue
            raise ValidationFailed("A proposed name or type is invalid.") from None
        except ValidationFailed:
            if not explicit:
                continue
            raise
        if item is not None:
            items.append(item)
            if capture and len(items) > _MAX_NOTE_ITEMS:
                raise ValidationFailed(
                    f"Use up to {_MAX_NOTE_ITEMS} supported changes in one note."
                )
    if not items:
        message = (
            "No supported changes were found. Name existing entities and state a new role "
            "or a relationship using its label in the graph."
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
        ignored_lines=_ignored_lines(items, nonempty_lines),
    )
