"""Convert bounded synthetic requests and note decisions into reviewable Change Sets."""

import json
import re
from bisect import bisect_right
from datetime import UTC, date, datetime, timedelta
from hashlib import sha256
from typing import Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import ValidationError

from octopus.modules.ai.schemas import DraftIn, ProposalReceipt
from octopus.modules.changesets.schemas import (
    AddNode,
    AddOpportunity,
    AddRelationship,
    AddTask,
    ChangeItem,
    EditNodeFields,
    EditOpportunity,
    EditTaskStatus,
    ExistingNode,
    NodeDraft,
    RenameNode,
    SetRole,
    SourceSpan,
    StageIn,
    TemporaryNode,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.groups import list_groups
from octopus.modules.graph.opportunity_details import get_opportunity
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

    types = (
        await list_relationship_types(ctx, False)
        if any(not explicit for _, _, explicit in notes)
        else []
    )
    try:
        items = [] if capture else await _parse_actions(ctx, body.request, proposal_id)
    except ValidationError:
        raise ValidationFailed("A proposed name, group, or attribute is invalid.") from None
    for index, (command, span, explicit) in enumerate(notes):
        item_id = uuid5(proposal_id, str(index))
        try:
            if explicit:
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
            if len(items) > _MAX_NOTE_ITEMS:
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
