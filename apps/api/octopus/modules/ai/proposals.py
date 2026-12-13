"""Convert bounded synthetic requests and note decisions into reviewable Change Sets."""

import json
import re
from bisect import bisect_right
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import ValidationError

from octopus.modules.ai.provider import LLMProvider
from octopus.modules.ai.schemas import DraftIn, ProposalReceipt
from octopus.modules.changesets.schemas import (
    AddNode,
    AddOpportunity,
    AddRelationship,
    AddTask,
    CaptureConflict,
    ChangeItem,
    ChangeSetOut,
    EditNodeFields,
    EditOpportunity,
    EditTaskStatus,
    ExistingNode,
    NodeDraft,
    OpportunitySuggestion,
    RenameNode,
    SetRole,
    SourceSpan,
    StageIn,
    TemporaryNode,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.groups import list_groups
from octopus.modules.graph.opportunity_details import OpportunityNotes, get_opportunity
from octopus.modules.graph.queries import get_node, list_nodes
from octopus.modules.graph.schemas import ClaimIn, NodeOut, NodeSummary
from octopus.modules.ontology.compiler import PropertyInput, ValueInput
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.ontology.schemas import PropertyDefOut, RelationshipTypeOut
from octopus.modules.tasks.service import TaskStatus, list_tasks
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import has_invalid_characters

_CREATE = re.compile(r"(?:create|add) (?:an? )?(.+?) named (.+)", re.IGNORECASE)
_CREATE_FR = re.compile(r"cr(?:ée|éer|éez) (?:une? )?(.+?) nomm(?:é|ée) (.+)", re.IGNORECASE)
_DELIVERY_LEAD = re.compile(
    r"(?:cr(?:ée|éer|éez) un responsable de livraison|create a delivery lead)", re.IGNORECASE
)
_CREATE_OPPORTUNITY = re.compile(r"(?:create|add) (?:an? )?opportunity named (.+)", re.IGNORECASE)
_CREATE_TASK = re.compile(
    r"(?:create|add) (?:a )?task named (?P<title>.+?)"
    r"(?: for (?P<related>.+?))?(?: assigned to (?P<person>.+?))?(?: due (?:on )?(?P<due>.+))?",
    re.IGNORECASE,
)
_TASK_STATUS = re.compile(r"mark task (.+?) (open|in progress|done|archived)", re.IGNORECASE)
_NEW_OPPORTUNITY_FIELD = re.compile(r"(?:set|change|update) its (.+?) to (.+)", re.IGNORECASE)
_OPPORTUNITY_NOTES = {
    "description": "description",
    "pain": "identify_pain",
    "identify pain": "identify_pain",
    "metrics": "metrics",
    "decision criteria": "decision_criteria",
    "decision process": "decision_process",
    "paper process": "paper_process",
    "competition": "competition",
}
_TASK_STATUSES: dict[str, TaskStatus] = {
    "open": "open",
    "in progress": "in_progress",
    "done": "done",
    "archived": "archived",
}
_RENAME = re.compile(r"rename (.+?) to (.+)", re.IGNORECASE)
_CONNECT = re.compile(r"connect (.+?) to (.+?) with (.+)", re.IGNORECASE)
_SET_ROLE = re.compile(r"(?:change|set|update) (.+?)[\u2019']s role to (.+)", re.IGNORECASE)
_GROUP = re.compile(
    r"(?:add (.+?) to (?:the )?group (.+)|ajoute[ -](.+?) au groupe (.+))", re.IGNORECASE
)
_ATTRIBUTE = re.compile(
    r"(?:set|change|update) (.+?)[\u2019']s (.+?) to (.+)|"
    r"(?:modifie|renseigne) (?:l[\u2019']attribut )?(.+?) de (.+?) (?:à|en) (.+)",
    re.IGNORECASE,
)
_LINK = re.compile(
    r"(?:connect|link) (.+?) to (.+?)(?: with (.+))?|"
    r"relie[ -](.+?) à (.+?)(?: avec (.+))?",
    re.IGNORECASE,
)
_CHAT_REQUEST = re.compile(
    r"(?:(?:can|could|would|will) you |peux-tu )?(?:please )?", re.IGNORECASE
)
_ACTION_SEPARATOR = re.compile(
    r'"[^"]*"|“[^”]*”|;\s*|(?:,\s*(?:(?:and|then|puis)\s+)?|\s+(?:and then|and|then|et|puis)\s+)'
    r"(?=(?:create|add|rename|connect|link|set|change|update|mark|remove|delete|archive|"
    r"crée|créer|créez|ajoute|relie|modifie|renseigne|supprime)\b)",
    re.IGNORECASE,
)
_ACTIONS = (
    _GROUP,
    _CREATE,
    _CREATE_FR,
    _DELIVERY_LEAD,
    _RENAME,
    _LINK,
    _ATTRIBUTE,
    _CREATE_OPPORTUNITY,
    _CREATE_TASK,
    _TASK_STATUS,
    _NEW_OPPORTUNITY_FIELD,
)
_DECISION = re.compile(r"(?:decision|action(?: item)?)\s*:\s*", re.IGNORECASE)
_MEETING_TASK = re.compile(r"(.+?) to (.+?)(?: for (.+?))?(?: by (.+))?", re.IGNORECASE)
_MEDPICC_NOTE = re.compile(
    r"(.+?)[\u2019']s (pain|identify pain|metrics|decision criteria|decision process|"
    r"paper process|competition|champion|economic buyer|description) (?:is|are) (.+)",
    re.IGNORECASE,
)
_SIGNAL = re.compile(r"(.+?) (pain|potential sponsor|upcoming decision)\s*:\s*(.+)", re.IGNORECASE)
_ROLE_NOTE = re.compile(
    r"(.+?) (?:is now (?:the|an?)|has taken (?:on )?the role of|"
    r"prend le rôle de|occupe désormais le poste de) (.+)",
    re.IGNORECASE,
)
_SENTENCE = re.compile(r".+?(?:[.!?](?=\s|$)|$)")
_BULLET = re.compile(r"^(?:[-*•]|\d+[.)])\s+")
_MAX_NOTE_ITEMS = 10
_MAX_MODEL_EXCERPTS = 24
_MODEL_CAPTURE_RATIONALE = "Extracted by Claude from the source passage."
_REQUEST_HELP = (
    "Name the entities and the changes to review. For example: Create a Person named "
    "Delivery Lead, add it to group Delivery Partner A, and connect it to Education Ontology "
    "with Contributes to."
)


def _trim(text: str) -> str:
    return text.strip().strip('"“”').strip()


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


def _action_parts(message: str) -> list[str]:
    start = 0
    parts: list[str] = []
    for token in _ACTION_SEPARATOR.finditer(message):
        if token[0].startswith(('"', "“")):
            continue
        parts.append(message[start : token.start()].strip())
        start = token.end()
    return [*parts, message[start:].strip()]


def explicit_chat_change(message: str) -> str | None:
    if re.search(r"[\r\n]|[.!?]\s+\S", message):
        return None
    prefix = _CHAT_REQUEST.match(message)
    assert prefix is not None
    if message.endswith("?") and not prefix.group():
        return None
    command = message[prefix.end() :].rstrip(".!?")
    first = _action_parts(command)[0]
    if any(pattern.fullmatch(first) for pattern in _ACTIONS):
        return command
    return None


async def _resolve_node(ctx: WorkspaceContext, name: str) -> NodeSummary:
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
    return result.items[0]


def _existing(node: NodeSummary | NodeOut) -> ExistingNode:
    return ExistingNode(kind="node", id=node.id, version=node.version)


async def _node(ctx: WorkspaceContext, name: str) -> ExistingNode:
    return _existing(await _resolve_node(ctx, name))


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


def _new_entity(items: list[ChangeItem], name: str) -> AddNode | None:
    created = [item for item in items if isinstance(item, AddNode)]
    key = _key(_trim(name))
    if key in {"it", "the new entity", "le", "la", "lui"}:
        if len(created) != 1:
            raise ValidationFailed("Name the entity you want to change.", code="ambiguous_entity")
        return created[0]
    matches = [item for item in created if _key(item.node.display_name or "") == key]
    if len(matches) > 1:
        raise ValidationFailed("Give each new entity a distinct name.", code="ambiguous_entity")
    return matches[0] if matches else None


async def _target(
    ctx: WorkspaceContext, items: list[ChangeItem], name: str
) -> tuple[ExistingNode | TemporaryNode, str]:
    opportunities = [item for item in items if isinstance(item, AddOpportunity)]
    if _key(name) == "the opportunity" or (_key(name) == "it" and opportunities):
        if len(opportunities) != 1 or (
            _key(name) == "it" and any(isinstance(item, AddNode) for item in items)
        ):
            raise ValidationFailed("Name the entity or opportunity you want to link.")
        return TemporaryNode(kind="temporary", id=opportunities[0].id), "opportunity"
    for opportunity in opportunities:
        if _key(opportunity.display_name) == _key(_trim(name)):
            return TemporaryNode(kind="temporary", id=opportunity.id), "opportunity"
    if new := _new_entity(items, name):
        return TemporaryNode(kind="temporary", id=new.id), new.node.node_type_key
    node = await _resolve_node(ctx, name)
    return _existing(node), node.type.key


async def _relationship(
    ctx: WorkspaceContext,
    items: list[ChangeItem],
    item_id: UUID,
    name: str,
    other: str,
    kind: str | None,
) -> AddRelationship:
    source, source_type = await _target(ctx, items, name)
    target, target_type = await _target(ctx, items, other)
    matches: list[RelationshipTypeOut] = []
    for record in await list_relationship_types(ctx, False):
        if kind is not None and _key(_trim(kind)) not in (
            _key(record.label),
            _key(record.key),
            _key(record.forward_label),
        ):
            continue
        if record.source_types is not None and source_type not in {
            t.key for t in record.source_types
        }:
            continue
        if record.target_types is not None and target_type not in {
            t.key for t in record.target_types
        }:
            continue
        matches.append(record)
    if len(matches) != 1 and kind is None and isinstance(source, TemporaryNode):
        # A new contributor can be proposed with the workspace's conventional project link.
        # The inferred type is visible in review and is only applied with explicit approval.
        matches = [record for record in matches if record.key == "contributes_to"]
    if len(matches) != 1:
        raise ValidationFailed(
            "Specify one compatible relationship type, such as Contributes to or Leads.",
            code="ambiguous_ontology",
        )
    return AddRelationship(
        id=item_id,
        action="create_relationship",
        source=source,
        target=target,
        relationship_type_key=matches[0].key,
        rationale="Suggested relationship type. Review before applying." if kind is None else None,
    )


def _property_value(definition: PropertyDefOut, value: str) -> ValueInput:
    raw = _trim(value)
    parsed: Any = raw
    if definition.datatype == "date" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        parsed = {"date": raw, "precision": "day"}
    elif definition.datatype == "boolean":
        booleans = {
            "true": True,
            "yes": True,
            "oui": True,
            "false": False,
            "no": False,
            "non": False,
        }
        parsed = booleans.get(_key(raw), raw)
    elif definition.datatype == "single_select":
        options = [
            option.key
            for option in definition.options
            if _key(raw) in (_key(option.key), _key(option.label))
        ]
        parsed = options[0] if len(options) == 1 else raw
    elif definition.datatype in {"money", "date_range", "multi_select"}:
        try:
            parsed = json.loads(value)
        except (ValueError, RecursionError):
            raise ValidationFailed("Enter the attribute value in its configured format.") from None
    return ValueInput(state="value", value=parsed)


async def _edit_fields(
    ctx: WorkspaceContext,
    items: list[ChangeItem],
    item_id: UUID,
    name: str,
    *,
    group: str | None = None,
    attribute: tuple[str, str] | None = None,
    display_name: str | None = None,
) -> None:
    new = _new_entity(items, name)
    existing = None if new else await _resolve_node(ctx, name)
    prior = next(
        (
            item
            for item in items
            if isinstance(item, EditNodeFields) and existing and item.node.id == existing.id
        ),
        None,
    )
    groups: list[str] | None
    properties: dict[str, PropertyInput | None]
    if new is not None:
        groups, properties = new.node.groups, dict(new.node.properties)
        type_key = new.node.node_type_key
    else:
        assert existing is not None
        if prior is not None and prior.node.version != existing.version:
            raise VersionConflict("The entity changed while preparing the request. Try again.")
        groups, properties = (
            prior.groups if prior else None,
            dict(prior.properties) if prior else {},
        )
        type_key = existing.type.key
    if group is not None:
        matches = [
            row.name for row in await list_groups(ctx) if _key(row.name) == _key(_trim(group))
        ]
        if len(matches) != 1:
            raise ValidationFailed(
                "Specify one existing group in this workspace.", code="unknown_group"
            )
        current = (
            groups if groups is not None else (existing.groups if existing is not None else [])
        )
        groups = list(dict.fromkeys([*current, matches[0]]))
    if attribute is not None:
        property_name, value = attribute
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        choices = (
            [
                prop
                for prop in node_type.properties
                if _key(_trim(property_name)) in (_key(prop.key), _key(prop.label))
            ]
            if node_type is not None
            else []
        )
        if len(choices) != 1 or choices[0].is_temporal or choices[0].datatype == "user_ref":
            raise ValidationFailed("Choose a non-temporal attribute defined for this entity type.")
        properties[choices[0].key] = _property_value(choices[0], value)
    if new is not None:
        values = new.node.model_dump()
        values.update(groups=groups or [], properties=properties)
        if display_name is not None:
            values["display_name"] = display_name
        items[items.index(new)] = new.model_copy(update={"node": NodeDraft.model_validate(values)})
    else:
        assert existing is not None
        update = EditNodeFields(
            id=prior.id if prior else item_id,
            action="edit_node_fields",
            node=_existing(existing),
            groups=groups,
            properties=properties,
            display_name=display_name
            if display_name is not None
            else (prior.display_name if prior else None),
        )
        if prior:
            items[items.index(prior)] = update
        else:
            items.append(update)


async def _parse_actions(
    ctx: WorkspaceContext, request: str, proposal_id: UUID
) -> list[ChangeItem]:
    parts = _action_parts(request.strip().rstrip(".!"))
    if len(parts) > 20:
        raise ValidationFailed("Use up to 20 actions in a request.")
    items: list[ChangeItem] = []
    for index, part in enumerate(parts):
        item_id = uuid5(proposal_id, str(index))
        if opportunity := _CREATE_OPPORTUNITY.fullmatch(part):
            name = _trim(opportunity[1])
            if any(
                isinstance(item, AddOpportunity) and _key(item.display_name) == _key(name)
                for item in items
            ):
                raise ValidationFailed("Give each new opportunity a distinct name.")
            items.append(AddOpportunity(id=item_id, action="create_opportunity", display_name=name))
        elif task := _CREATE_TASK.fullmatch(part):
            person, related = task["person"], task["related"]
            assignee = (await _target(ctx, items, person))[0] if person is not None else None
            items.append(
                AddTask(
                    id=item_id,
                    action="create_task",
                    title=_trim(task["title"]),
                    assignee=assignee,
                    related=(await _target(ctx, items, related))[0]
                    if related is not None
                    else None,
                    due_on=_task_due_on(task["due"]),
                )
            )
        elif status := _TASK_STATUS.fullmatch(part):
            matches = [
                task for task in await list_tasks(ctx) if _key(task.title) == _key(_trim(status[1]))
            ]
            if len(matches) != 1:
                raise ValidationFailed("Specify one active task by its exact title.")
            items.append(
                EditTaskStatus(
                    id=item_id,
                    action="update_task_status",
                    task_id=matches[0].id,
                    version=matches[0].version,
                    status=_TASK_STATUSES[_key(status[2])],
                )
            )
        elif new_field := _NEW_OPPORTUNITY_FIELD.fullmatch(part):
            if not await _edit_opportunity(ctx, items, item_id, None, new_field[1], new_field[2]):
                raise ValidationFailed("Choose a MEDPICC field or stakeholder role.")
        elif group := _GROUP.fullmatch(part):
            name, label = (group[1], group[2]) if group[1] is not None else (group[3], group[4])
            await _edit_fields(ctx, items, item_id, name, group=label)
        elif relation := _LINK.fullmatch(part):
            source, target, kind = (
                (relation[1], relation[2], relation[3])
                if relation[1] is not None
                else (relation[4], relation[5], relation[6])
            )
            items.append(await _relationship(ctx, items, item_id, source, target, kind))
        elif attribute := _ATTRIBUTE.fullmatch(part):
            name, key, value = (
                (attribute[1], attribute[2], attribute[3])
                if attribute[1] is not None
                else (attribute[5], attribute[4], attribute[6])
            )
            if not await _edit_opportunity(ctx, items, item_id, name, key, value):
                await _edit_fields(ctx, items, item_id, name, attribute=(key, value))
        elif len(parts) > 1 and (rename := _RENAME.fullmatch(part)):
            await _edit_fields(ctx, items, item_id, rename[1], display_name=_trim(rename[2]))
        else:
            if create := _CREATE_FR.fullmatch(part):
                part = f"Create a {create[1]} named {create[2]}"
            elif _DELIVERY_LEAD.fullmatch(part):
                name = (
                    "Responsable de livraison"
                    if part.casefold().startswith("cré")
                    else "Delivery Lead"
                )
                part = f"Create a Person named {name}"
            item = await _parse(ctx, part, item_id, None)
            if item is None:
                raise ValidationFailed(_REQUEST_HELP, code="unsupported_request")
            items.append(item)
    return items


def _task_due_on(raw: str | None) -> date | None:
    if raw is None:
        return None
    try:
        return date.fromisoformat(_trim(raw))
    except ValueError:
        weekdays = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        if _key(raw) not in weekdays:
            raise ValidationFailed("Use a weekday or a date in YYYY-MM-DD format.") from None
        today = datetime.now(UTC).date()
        return today + timedelta(days=(weekdays.index(_key(raw)) - today.weekday()) % 7 or 7)


async def _edit_opportunity(
    ctx: WorkspaceContext,
    items: list[ChangeItem],
    item_id: UUID,
    name: str | None,
    field: str,
    value: str,
) -> bool:
    key = _key(_trim(field)).replace("_", " ")
    if key not in {*_OPPORTUNITY_NOTES, "champion", "economic buyer"}:
        return False
    matching = [
        item
        for item in items
        if isinstance(item, AddOpportunity)
        and (name is None or _key(item.display_name) == _key(_trim(name)))
    ]
    if len(matching) > 1 or (name is None and not matching):
        raise ValidationFailed("Name the opportunity you want to update.")
    prior: AddOpportunity | EditOpportunity
    if matching:
        prior = matching[0]
    else:
        assert name is not None
        node = await _resolve_node(ctx, name)
        if node.type.key != "opportunity":
            return False
        existing = next(
            (
                item
                for item in items
                if isinstance(item, EditOpportunity) and item.node.id == node.id
            ),
            None,
        )
        if existing is not None:
            prior = existing
        else:
            current = await get_opportunity(ctx, node.id)
            people = {
                entry.id: _existing(await get_node(ctx, entry.id))
                for entry in [*current.champion, *current.economic_buyer]
            }
            prior = EditOpportunity(
                id=item_id,
                action="update_opportunity",
                node=_existing(node),
                expected_version=current.version,
                display_name=current.display_name,
                notes=current.notes,
                champion=[people[entry.id] for entry in current.champion],
                economic_buyer=[people[entry.id] for entry in current.economic_buyer],
                previous_champion=[entry.id for entry in current.champion],
                previous_economic_buyer=[entry.id for entry in current.economic_buyer],
            )
            items.append(prior)
    index = items.index(prior)
    if key in _OPPORTUNITY_NOTES:
        notes = type(prior.notes).model_validate(
            prior.notes.model_dump() | {_OPPORTUNITY_NOTES[key]: _trim(value)}
        )
        items[index] = prior.model_copy(update={"notes": notes})
    else:
        person, _ = await _target(ctx, items, value)
        items[index] = prior.model_copy(update={key.replace(" ", "_"): [person]})
    return True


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
            bullet = _BULLET.match(stripped)
            skip = bullet.end() if bullet else 0
            content = stripped[skip:]
            if (
                _DECISION.match(content)
                or _SIGNAL.fullmatch(content)
                or _MEDPICC_NOTE.fullmatch(content)
            ):
                segments = [(skip, content)]
            else:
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


def _ignored_lines(
    items: list[ChangeItem], conflicts: list[CaptureConflict], nonempty_lines: list[int]
) -> int:
    spans = [
        span for item in items for span in [item.source_span, *item.supporting_spans] if span
    ] + [span for conflict in conflicts for span in conflict.quotes]
    represented = {bisect_right(nonempty_lines, span.start) for span in spans}
    return len(nonempty_lines) - len(represented)


def proposal_receipt(
    change_set: ChangeSetOut, nonempty_lines: list[int] | None = None
) -> ProposalReceipt:
    evidence: dict[UUID, None] = {}
    for item in change_set.items:
        if isinstance(item, AddOpportunity) and item.suggestion:
            evidence[item.suggestion.topic.id] = None
            if item.suggestion.sponsor:
                evidence[item.suggestion.sponsor.id] = None
    return ProposalReceipt(
        change_set_id=change_set.id,
        fingerprint=change_set.fingerprint,
        distribution=change_set.distribution,
        ignored_lines=(
            _ignored_lines(change_set.items, change_set.labels.capture_conflicts, nonempty_lines)
            if nonempty_lines
            else 0
        ),
        evidence_node_ids=list(evidence),
    )


def _with_quote(item: ChangeItem, span: SourceSpan) -> ChangeItem:
    if item.source_span is None:
        return item.model_copy(update={"source_span": span})
    if span == item.source_span or span in item.supporting_spans:
        return item
    return item.model_copy(update={"supporting_spans": [*item.supporting_spans, span][:10]})


def _note_conflict(message: str, first: SourceSpan, second: SourceSpan) -> CaptureConflict:
    return CaptureConflict(message=message, quotes=[first, second])


async def _explicit_note(
    ctx: WorkspaceContext, command: str, item_id: UUID, span: SourceSpan
) -> list[ChangeItem]:
    if len(_action_parts(command)) == 1 and not (
        _CREATE_OPPORTUNITY.fullmatch(command.rstrip(".!"))
        or _CREATE_TASK.fullmatch(command.rstrip(".!"))
    ):
        item = await _parse(ctx, command.rstrip(".!"), item_id, span)
        if item is not None:
            return [item]
    if (
        span.quote.casefold().startswith("action")
        and not explicit_chat_change(command)
        and (task := _MEETING_TASK.fullmatch(command.rstrip(".!")))
    ):
        person, title, related, due = task.groups()
        return [
            AddTask(
                action="create_task",
                id=item_id,
                title=_trim(title),
                assignee=await _node(ctx, person),
                related=await _node(ctx, related) if related else None,
                due_on=_task_due_on(due),
                source_span=span,
            )
        ]
    if explicit_chat_change(command) is None:
        return []
    return [_with_quote(item, span) for item in await _parse_actions(ctx, command, item_id)]


type Signal = tuple[str, SourceSpan]


async def _suggest_opportunity(
    ctx: WorkspaceContext, topic: NodeSummary, signals: dict[str, Signal], proposal_id: UUID
) -> AddOpportunity | None:
    pain = signals.get("pain")
    decision = signals.get("upcoming decision")
    sponsor_signal = signals.get("potential sponsor")
    sponsor = None
    if sponsor_signal:
        with suppress(ValidationFailed):
            sponsor = await _node(ctx, sponsor_signal[0])
    if pain is None or (sponsor is None and decision is None):
        return None
    title = f"{topic.display_name[:180]} follow-up"
    existing = await list_nodes(
        ctx,
        type_key="opportunity",
        q=title,
        include_archived=False,
        limit=1,
        cursor=None,
        match_exact=True,
    )
    if existing.items:
        return None
    supporting = ([sponsor_signal[1]] if sponsor_signal and sponsor else []) + (
        [decision[1]] if decision else []
    )
    questions = ["Confirm this is a distinct opportunity and agree on the next step."]
    if sponsor is None:
        questions.append("Confirm who will sponsor the opportunity.")
    else:
        questions.append("Confirm the named potential sponsor's role.")
    if decision is None:
        questions.append("Confirm when and how a buying decision will be made.")
    return AddOpportunity(
        id=uuid5(proposal_id, f"suggestion/{topic.id}"),
        action="create_opportunity",
        display_name=title,
        source_span=pain[1],
        supporting_spans=supporting,
        notes=OpportunityNotes(
            identify_pain=pain[0], decision_process=decision[0] if decision else ""
        ),
        suggestion=OpportunitySuggestion(
            topic=_existing(topic),
            sponsor=sponsor,
            open_questions=questions,
        ),
    )


async def _capture_items(
    ctx: WorkspaceContext,
    notes: list[tuple[str, SourceSpan, bool]],
    proposal_id: UUID,
) -> tuple[list[ChangeItem], list[CaptureConflict]]:
    types = await list_relationship_types(ctx, False)
    items: list[ChangeItem] = []
    opportunity_edits: list[ChangeItem] = []
    conflicts: list[CaptureConflict] = []
    medpicc: dict[tuple[UUID, str], Signal] = {}
    topics: dict[UUID, NodeSummary] = {}
    signals: dict[UUID, dict[str, Signal]] = {}
    blocked_topics: set[UUID] = set()
    blocked_opportunities: set[UUID] = set()
    for index, (command, span, explicit) in enumerate(notes):
        item_id = uuid5(proposal_id, str(index))
        try:
            if explicit:
                items.extend(await _explicit_note(ctx, command, item_id, span))
            elif signal := _SIGNAL.fullmatch(command.rstrip(".!")):
                topic = await _resolve_node(ctx, signal[1])
                if topic.type.key == "opportunity":
                    continue
                topics[topic.id] = topic
                observed = signals.setdefault(topic.id, {})
                key, value = _key(signal[2]), _trim(signal[3])
                if (prior := observed.get(key)) is not None and _key(prior[0]) != _key(value):
                    if topic.id not in blocked_topics:
                        conflicts.append(
                            _note_conflict(
                                f"The notes give different {key} signals for the same entity.",
                                prior[1],
                                span,
                            )
                        )
                    blocked_topics.add(topic.id)
                else:
                    observed.setdefault(key, (value, span))
            elif update := _MEDPICC_NOTE.fullmatch(command.rstrip(".!")):
                opportunity = await _resolve_node(ctx, update[1])
                if opportunity.type.key != "opportunity":
                    continue
                key, value = _key(update[2]), _trim(update[3])
                key = _OPPORTUNITY_NOTES.get(key, key)
                previous = medpicc.get((opportunity.id, key))
                if previous and _key(previous[0]) != _key(value):
                    if opportunity.id not in blocked_opportunities:
                        conflicts.append(
                            _note_conflict(
                                "The notes give different values for the same MEDPICC field.",
                                previous[1],
                                span,
                            )
                        )
                    blocked_opportunities.add(opportunity.id)
                    continue
                if await _edit_opportunity(
                    ctx, opportunity_edits, item_id, update[1], update[2], value
                ):
                    medpicc[(opportunity.id, key)] = (value, span)
                    for position, item in enumerate(opportunity_edits):
                        if isinstance(item, EditOpportunity) and item.node.id == opportunity.id:
                            opportunity_edits[position] = _with_quote(item, span)
            elif statement := await _parse_note_statement(ctx, command, item_id, span, types):
                items.append(statement)
        except ValidationError:
            if explicit:
                raise ValidationFailed("A proposed name or type is invalid.") from None
        except ValidationFailed:
            if explicit:
                raise
        if len(items) + len(opportunity_edits) > _MAX_NOTE_ITEMS:
            raise ValidationFailed(f"Use up to {_MAX_NOTE_ITEMS} supported changes in one note.")

    items.extend(
        item
        for item in opportunity_edits
        if isinstance(item, EditOpportunity) and item.node.id not in blocked_opportunities
    )
    planned = {_key(item.display_name) for item in items if isinstance(item, AddOpportunity)}
    for key, topic in topics.items():
        if key in blocked_topics:
            continue
        suggestion = await _suggest_opportunity(ctx, topic, signals[key], proposal_id)
        if suggestion is not None and _key(suggestion.display_name) not in planned:
            items.append(suggestion)
            planned.add(_key(suggestion.display_name))
    items, competing = _resolve_note_conflicts(items)
    if len(items) > _MAX_NOTE_ITEMS:
        raise ValidationFailed(f"Use up to {_MAX_NOTE_ITEMS} supported changes in one note.")
    return items, [*conflicts, *competing][:10]


def _write_target(item: ChangeItem) -> tuple[str, UUID] | None:
    if isinstance(item, RenameNode | SetRole | EditNodeFields | EditOpportunity):
        return "entity", item.node.id
    if isinstance(item, EditTaskStatus):
        return "task", item.task_id
    return None


def _resolve_note_conflicts(
    items: list[ChangeItem],
) -> tuple[list[ChangeItem], list[CaptureConflict]]:
    unique: list[ChangeItem] = []
    indexed: dict[tuple[str, UUID], int] = {}
    blocked: set[UUID] = set()
    conflicts: list[CaptureConflict] = []
    metadata = {"id", "source_span", "supporting_spans", "rationale"}
    for item in items:
        target = _write_target(item)
        if target is None or target not in indexed:
            if target is not None:
                indexed[target] = len(unique)
            unique.append(item)
            continue
        position = indexed[target]
        prior = unique[position]
        if prior.id in blocked:
            continue
        if prior.model_dump(exclude=metadata) == item.model_dump(exclude=metadata):
            for span in [item.source_span, *item.supporting_spans]:
                if span:
                    prior = _with_quote(prior, span)
            unique[position] = prior
        elif prior.source_span and item.source_span:
            conflicts.append(
                _note_conflict(
                    f"The notes contain competing changes for the same {target[0]}.",
                    prior.source_span,
                    item.source_span,
                )
            )
            blocked.add(prior.id)
    return [item for item in unique if item.id not in blocked], conflicts


def _in_excerpt(value: str, quote: str) -> bool:
    return not has_invalid_characters(value) and bool(
        re.search(rf"(?<!\w){re.escape(value)}(?!\w)", quote)
    )


async def _extract_with_provider(
    ctx: WorkspaceContext,
    provider: LLMProvider,
    notes: list[tuple[str, SourceSpan, bool]],
    proposal_id: UUID,
) -> tuple[list[ChangeItem], list[CaptureConflict]]:
    spans = [
        span for statement, span, explicit in notes if not explicit and not statement.endswith("?")
    ][:_MAX_MODEL_EXCERPTS]
    if not spans:
        return [], []
    lines: list[tuple[str, SourceSpan, bool]] = []
    tasks: list[AddTask] = []
    seen: set[tuple[str, ...]] = set()
    candidates = await provider.extract_notes([span.quote for span in spans])
    for candidate in candidates[:_MAX_NOTE_ITEMS]:
        if not 0 <= candidate.index < len(spans):
            continue
        span = spans[candidate.index]
        kind, subject, value = candidate.kind, candidate.subject, candidate.value
        parts = (subject, value, candidate.related or "", candidate.due or "")
        key = (kind, *parts)
        if key in seen or any(part and not _in_excerpt(part, span.quote) for part in parts):
            continue
        seen.add(key)
        if kind == "task":
            if candidate.due and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", candidate.due):
                continue
            try:
                tasks.append(
                    AddTask(
                        id=uuid5(proposal_id, f"model-task/{len(tasks)}"),
                        action="create_task",
                        title=value,
                        assignee=await _node(ctx, subject),
                        related=await _node(ctx, candidate.related) if candidate.related else None,
                        due_on=_task_due_on(candidate.due),
                        source_span=span,
                    )
                )
            except (ValidationError, ValidationFailed):
                continue
        elif candidate.related or candidate.due:
            continue
        elif kind == "role":
            lines.append((f"{subject} is now the {value}", span, False))
        elif kind in ("opportunity pain", "potential sponsor", "upcoming decision"):
            signal = "pain" if kind == "opportunity pain" else kind
            lines.append((f"{subject} {signal}: {value}", span, False))
        else:
            lines.append((f"{subject}'s {kind} is {value}", span, False))
    items, conflicts = await _capture_items(ctx, lines, proposal_id) if lines else ([], [])
    return [
        item.model_copy(update={"rationale": _MODEL_CAPTURE_RATIONALE}) for item in [*items, *tasks]
    ], conflicts


async def stage_request(
    ctx: WorkspaceContext,
    body: DraftIn,
    *,
    capture: bool,
    note_provider: LLMProvider | None = None,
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
        return proposal_receipt(existing, nonempty_lines)
    try:
        items, conflicts = (
            await _capture_items(ctx, notes, proposal_id)
            if capture
            else (await _parse_actions(ctx, body.request, proposal_id), [])
        )
        if (
            capture
            and note_provider
            and body.allow_model_capture
            and not body.internal_only
            and not items
            and not conflicts
        ):
            items, conflicts = await _extract_with_provider(ctx, note_provider, notes, proposal_id)
    except ValidationError:
        raise ValidationFailed("A proposed name, group, or attribute is invalid.") from None
    if not items:
        if conflicts:
            first = conflicts[0]
            sources = "\n".join(f"“{span.quote}”" for span in first.quotes)
            raise ValidationFailed(
                f"{first.message}\n{sources}\nWhich version should I keep?",
                code="capture_conflict",
            )
        message = (
            "No supported changes were found. Name the entities and state the role, "
            "relationship, task, or MEDPICC update."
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
        capture_conflicts=conflicts,
    )
    result = await dispatch(ctx.model_copy(update={"origin": "ai"}), command, handle_stage)
    return proposal_receipt(result.value, nonempty_lines)
