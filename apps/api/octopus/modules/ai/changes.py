"""Turn the agent's typed actions into a reviewable Change Set. Nothing here applies a change."""

import json
import re
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from octopus.modules.ai.schemas import ProposalReceipt
from octopus.modules.ai.service import MAX_CLIENT_TEXT, closest_names
from octopus.modules.changesets.schemas import (
    AddClientEntryItem,
    AddNode,
    AddNodeNote,
    AddOpportunity,
    AddRelationship,
    AddTask,
    ChangeItem,
    ChangeSetOut,
    EditClientEntryItem,
    EditNodeFields,
    EditOpportunity,
    EditTaskStatus,
    ExistingNode,
    NodeDraft,
    StageIn,
    TemporaryNode,
)
from octopus.modules.changesets.service import Stage, get_change_set, handle_stage
from octopus.modules.client.service import list_entries
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.channels import list_channels
from octopus.modules.graph.groups import list_group_categories, list_groups
from octopus.modules.graph.opportunity_details import get_opportunity
from octopus.modules.graph.queries import get_node, list_nodes
from octopus.modules.graph.schemas import (
    EventStatus,
    MilestoneStatus,
    NodeOut,
    NodeSummary,
    PowerInterest,
    PowerInterestPatch,
)
from octopus.modules.ontology.compiler import PropertyInput, ValueInput
from octopus.modules.ontology.queries import list_node_types, list_relationship_types
from octopus.modules.ontology.schemas import NodeTypeOut, PropertyDefOut, RelationshipTypeOut
from octopus.modules.tasks.service import list_tasks
from octopus.modules.workspaces.queries import get_workspace
from octopus.platform.errors import ForbiddenAction, NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl, NoControlMultiline

MAX_ACTIONS = 20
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
_WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")

Text = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200), NoControl
]
# An event's or milestone's subject: the label drawn on the graph, so it must stay short.
SUBJECT_MAX = 60
Subject = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=SUBJECT_MAX),
    NoControl,
    Field(
        description=(
            "The subject: the label shown on the graph. At most 6 words and 60 characters, "
            'for example "RLS for Al Ain" or "Steering committee". Put every detail in '
            "description, not here."
        )
    ),
]


class _Action(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateEntity(_Action):
    kind: Literal["create_entity"]
    entity_type: Text
    name: Text


class RenameEntity(_Action):
    kind: Literal["rename_entity"]
    name: Text
    new_name: Text


class Connect(_Action):
    kind: Literal["connect"]
    from_name: Text
    to_name: Text
    relationship_type: Text | None = None


class SetAttribute(_Action):
    kind: Literal["set_attribute"]
    name: Text
    attribute: Text
    value: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
        NoControlMultiline,
    ]


class SetPowerInterest(_Action):
    """Only when the user states it or the pasted notes clearly say it; never a guess."""

    kind: Literal["set_power_interest"]
    name: Text
    value: Annotated[
        PowerInterest | Literal["clear"],
        Field(
            description=(
                "manage_closely = high power, high interest; keep_satisfied = high power, lower "
                "interest; keep_informed = lower power, high interest; monitor = lower power, "
                "lower interest; clear = remove the value. Only for entity types the Power & "
                "interest category applies to, and only as the user or their notes state it."
            )
        ),
    ]


class AddToGroup(_Action):
    """Give an entity a group value. Groups are values in categories such as Company; a record
    has at most one value per category, so this replaces the entity's other value in the same
    category. Power & interest is the built-in category: set it with set_power_interest."""

    kind: Literal["add_to_group"]
    name: Text
    group: Annotated[
        Text,
        Field(
            description=(
                "An existing group value in this workspace, e.g. a company. Values belong to "
                "categories such as Company; a record holds at most one value per category, so "
                "this replaces its other value in that category. The category must apply to the "
                "entity's type. Power & interest is set with set_power_interest, not here."
            ),
        ),
    ]


class CreateTask(_Action):
    kind: Literal["create_task"]
    title: Text
    assignee: Text | None = None
    related: Text | None = None
    due_on: Annotated[str | None, Field(max_length=40)] = None


class SetTaskStatus(_Action):
    kind: Literal["set_task_status"]
    title: Text
    status: Literal["open", "in_progress", "done", "archived"]


class CreateOpportunity(_Action):
    kind: Literal["create_opportunity"]
    name: Text


class CreateEvent(_Action):
    """A meeting, visit, workshop or other dated event, linked to the people and things involved.

    A planned event has not happened yet; applying it also creates a "Confirm: ..." task.
    """

    kind: Literal["create_event"]
    title: Subject
    description: Annotated[
        str | None,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=4000),
        Field(
            description=(
                "The details: what it is about, decisions, context, in a few factual sentences. "
                "Fill it whenever the user or the notes give more than the subject."
            )
        ),
    ] = None
    date: Annotated[str, Field(max_length=40, description="YYYY-MM-DD.")]
    involves: Annotated[
        list[Text],
        Field(max_length=20, description="Exact names of existing or new entities involved."),
    ] = Field(default_factory=lambda: list[str]())
    status: Literal["planned", "confirmed"] = Field(
        default="planned",
        description="planned unless the user says it already happened (then confirmed).",
    )
    entity_type: Text | None = Field(
        default=None, description="The event type's name; only when there are several."
    )
    relationship_type: Text | None = Field(
        default=None, description="How the event links to them, for example involves."
    )
    important: bool = Field(
        default=False, description="True only when the user says it is important."
    )
    channel: Text | None = Field(
        default=None,
        description=(
            "Optional: how it happened, one of the workspace's event channels (for example "
            "Meeting, Call, Email, Chat, Workshop, Work). Work is a dated piece of work the "
            "team delivered. Only when the user or the notes say so."
        ),
    )


class UpdateEvent(_Action):
    """Confirm that a planned event happened, put it back to planned, move its date, or set its
    channel.

    Confirming closes its "Confirm: ..." task; marking that task done never confirms the event.
    """

    kind: Literal["update_event"]
    name: Text
    status: Literal["planned", "confirmed"] | None = None
    date: Annotated[str | None, Field(max_length=40, description="New date, YYYY-MM-DD.")] = None
    channel: Text | None = Field(
        default=None,
        description='One of the workspace\'s event channels, or "none" to remove the channel.',
    )


class CreateMilestone(_Action):
    """A goal with a target date, an optional owner (a person) and the milestones it depends on.

    Its status starts not started unless the user states one. Progress comes from linked events;
    link an event with connect (for example "contributes to").
    """

    kind: Literal["create_milestone"]
    title: Subject
    description: Annotated[
        str | None,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=4000),
        Field(
            description=(
                "The details: what it is about, decisions, context, in a few factual sentences. "
                "Fill it whenever the user or the notes give more than the subject."
            )
        ),
    ] = None
    target_date: Annotated[str, Field(max_length=40, description="YYYY-MM-DD.")]
    owner: Text | None = Field(default=None, description="Exact name of the owning person.")
    depends_on: Annotated[
        list[Text],
        Field(max_length=20, description="Exact names of milestones this one depends on."),
    ] = Field(default_factory=lambda: list[str]())
    status: MilestoneStatus | None = Field(
        default=None, description="Only when the user states it; otherwise not_started."
    )
    entity_type: Text | None = Field(
        default=None, description="The milestone type's name; only when there are several."
    )


class UpdateMilestone(_Action):
    """Change a milestone's status or target date, only as the user asked.

    Never infer the status from its events. Achieving it while a milestone it depends on is not
    achieved is allowed; say so in your answer.
    """

    kind: Literal["update_milestone"]
    name: Text
    status: MilestoneStatus | None = None
    target_date: Annotated[
        str | None, Field(max_length=40, description="New target date, YYYY-MM-DD.")
    ] = None


class AddNoteAction(_Action):
    """A note on an entity whose type has notes on: useful information that fits no opportunity,
    milestone or event. Nothing harmful or disrespectful."""

    kind: Literal["add_note"]
    name: Text = Field(description="Exact name of the entity the note is about.")
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    claim_type: Literal["fact", "observation", "assumption"] = Field(
        default="observation", description="observation unless the user says fact or assumption."
    )
    personal: bool = Field(default=False, description="True when it is personal information.")
    important: bool = Field(
        default=False, description="True only when the user says it is important."
    )


def _plain_title(title: str) -> str:
    return " ".join("".join(c if c.isalnum() else " " for c in title.casefold()).split())


class AddClientEntryAction(_Action):
    """A new section on the Client page: workspace-level information that belongs to no single
    entity (ADR-0022). Only when no existing section fits; otherwise use edit_client_entry."""

    kind: Literal["add_client_entry"]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    claim_type: Literal["fact", "observation", "assumption", "proposal"] = Field(
        default="observation", description="observation unless the user says otherwise."
    )


class EditClientEntryAction(_Action):
    """Add, change or remove information in an existing Client section: send its whole new text.
    Pick the section yourself from get_client_context; the user need not name it."""

    kind: Literal["edit_client_entry"]
    entry_title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ] = Field(description="The section's current title, as get_client_context shows it.")
    new_title: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
        | None
    ) = None
    text: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
        | None
    ) = Field(default=None, description="The whole new text, not only the added part.")
    claim_type: Literal["fact", "observation", "assumption", "proposal"] | None = None


type Action = Annotated[
    CreateEntity
    | RenameEntity
    | Connect
    | SetAttribute
    | SetPowerInterest
    | AddToGroup
    | CreateTask
    | SetTaskStatus
    | CreateOpportunity
    | CreateEvent
    | UpdateEvent
    | CreateMilestone
    | UpdateMilestone
    | AddNoteAction
    | AddClientEntryAction
    | EditClientEntryAction,
    Field(discriminator="kind"),
]


class ProposeChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), NoControl
    ]
    actions: Annotated[list[Action], Field(min_length=1, max_length=MAX_ACTIONS)]


def _inline(node: Any, defs: dict[str, Any]) -> Any:
    if isinstance(node, dict):
        if "$ref" in node:
            return _inline(defs[node["$ref"].rsplit("/", 1)[-1]], defs)
        return {
            key: _inline(value, defs)
            for key, value in node.items()
            if key not in {"$defs", "title", "discriminator"}
        }
    if isinstance(node, list):
        return [_inline(value, defs) for value in node]
    return node


def _tool_schema() -> dict[str, object]:
    schema = ProposeChanges.model_json_schema()
    return _inline(schema, schema.get("$defs", {}))


PROPOSE_TOOL: dict[str, object] = {
    "name": "propose_changes",
    "description": (
        "Prepare graph changes for the user to review. This only stages a Change Set; the user "
        "applies it with one click and nothing changes until then. Use exact entity names "
        "(search first if unsure). Up to 20 actions, applied in order."
    ),
    "input_schema": _tool_schema(),
}


def _trim(text: str) -> str:
    return text.strip().strip('"“”').strip()


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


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
        found = "several active entities match" if result.items else "no active entity matches"
        raise ValidationFailed(
            f"Cannot resolve “{name}”: {found} that exact name or alias. "
            "Use search_nodes or ask the user which one they mean.",
            code="ambiguous_entity",
        )
    return result.items[0]


def _existing(node: NodeSummary | NodeOut) -> ExistingNode:
    return ExistingNode(kind="node", id=node.id, version=node.version)


def _new_entity(items: list[ChangeItem], name: str) -> AddNode | None:
    key = _key(_trim(name))
    matches = [
        item
        for item in items
        if isinstance(item, AddNode) and _key(item.node.display_name or "") == key
    ]
    if len(matches) > 1:
        raise ValidationFailed("Give each new entity a distinct name.", code="ambiguous_entity")
    return matches[0] if matches else None


async def _target(
    ctx: WorkspaceContext, items: list[ChangeItem], name: str
) -> tuple[ExistingNode | TemporaryNode, str]:
    for item in items:
        if isinstance(item, AddOpportunity) and _key(item.display_name) == _key(_trim(name)):
            return TemporaryNode(kind="temporary", id=item.id), "opportunity"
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
    if len(matches) != 1:
        options = ", ".join(sorted(record.forward_label for record in matches)) or "none"
        raise ValidationFailed(
            f"Specify one compatible relationship type for {name} → {other} "
            f"(compatible: {options}).",
            code="ambiguous_ontology",
        )
    return AddRelationship(
        id=item_id,
        action="create_relationship",
        source=source,
        target=target,
        relationship_type_key=matches[0].key,
        rationale="Requested for review.",
    )


def _property_value(definition: PropertyDefOut, value: str) -> ValueInput:
    raw = _trim(value)
    parsed: Any = raw
    if definition.datatype == "date" and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        parsed = {"date": raw, "precision": "day"}
    elif definition.datatype == "boolean":
        booleans = {"true": True, "yes": True, "false": False, "no": False}
        parsed = booleans.get(_key(raw), raw)
    elif definition.datatype == "single_select":
        options = [
            option.key
            for option in definition.options
            if _key(raw) in (_key(option.key), _key(option.label))
        ]
        parsed = options[0] if len(options) == 1 else raw
    elif definition.datatype == "text_list":
        parsed = [line.strip(" -•\t") for line in value.splitlines() if line.strip(" -•\t")]
    elif definition.datatype == "multi_select" and not raw.startswith("["):
        wanted = [part.strip() for part in raw.split(",") if part.strip()]
        parsed = [
            next(
                (o.key for o in definition.options if _key(w) in (_key(o.key), _key(o.label))),
                w,
            )
            for w in wanted
        ]
    elif definition.datatype == "date_range" and (
        found := re.fullmatch(r"(\d{4}-\d{2}-\d{2})\s*(?:to|-|\u2013)\s*(\d{4}-\d{2}-\d{2})", raw)
    ):
        parsed = {"from": found[1], "to": found[2]}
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
    power_interest: PowerInterestPatch = None,
    event_status: EventStatus | None = None,
    milestone_status: MilestoneStatus | None = None,
    starts_on: date | None = None,
    event_channel: UUID | Literal["clear"] | None = None,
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
        all_groups = await list_groups(ctx)
        matches = [row for row in all_groups if _key(row.name) == _key(_trim(group))]
        if len(matches) != 1:
            raise ValidationFailed(
                f"“{group}” is not an existing group in this workspace.", code="unknown_group"
            )
        chosen = matches[0]
        category = next(
            (c for c in await list_group_categories(ctx) if c.id == chosen.category_id), None
        )
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        current = (
            groups if groups is not None else (existing.groups if existing is not None else [])
        )
        held = {_key(g) for g in (existing.groups if existing is not None else [])}
        if (
            category is not None
            and _key(chosen.name) not in held
            and (node_type is None or node_type.id not in category.node_type_ids)
        ):
            label = node_type.label if node_type is not None else "this type"
            raise ValidationFailed(
                f"{category.name} doesn't apply to {label}.", code="group_not_for_type"
            )
        # One value per category: the new value replaces the entity's other one in it.
        same_category = {
            _key(row.name) for row in all_groups if row.category_id == chosen.category_id
        }
        kept = [g for g in current if _key(g) not in same_category]
        groups = list(dict.fromkeys([*kept, chosen.name]))
    if power_interest is not None:
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        if node_type is None or not node_type.has_power_interest:
            raise ValidationFailed(
                "This entity type does not have power / interest. An administrator can turn it "
                "on in the node type settings.",
                code="power_interest_not_enabled",
            )
    if event_channel is not None:
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        if node_type is None or not node_type.is_event:
            raise ValidationFailed(f"“{name}” is not an event.", code="event_not_enabled")
    if event_status is not None or milestone_status is not None or starts_on is not None:
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        if milestone_status is not None and (node_type is None or not node_type.is_milestone):
            raise ValidationFailed(f"“{name}” is not a milestone.", code="milestone_not_enabled")
        if event_status is not None and (node_type is None or not node_type.is_event):
            raise ValidationFailed(f"“{name}” is not an event.", code="event_not_enabled")
        if node_type is None or not (node_type.is_event or node_type.is_milestone):
            raise ValidationFailed(f"“{name}” is not an event or a milestone.")
    if attribute is not None:
        property_name, value = attribute
        node_type = next(
            (typ for typ in await list_node_types(ctx, False) if typ.key == type_key), None
        )
        settable = (
            [p for p in node_type.properties if not p.is_temporal and p.datatype != "user_ref"]
            if node_type is not None
            else []
        )
        choices = closest_names(_trim(property_name), settable, lambda p: [p.label, p.key])
        if len(choices) != 1:
            label = node_type.label if node_type is not None else "this type"
            raise ValidationFailed(
                f"“{property_name}” is not one field of {label}. Its fields: "
                + (", ".join(p.label for p in settable) or "none")
                + ". Use one of these exact names, or describe_schema."
            )
        properties[choices[0].key] = _property_value(choices[0], value)
    if new is not None:
        values = new.node.model_dump()
        values.update(groups=groups or [], properties=properties)
        if display_name is not None:
            values["display_name"] = display_name
        if power_interest is not None:
            values["power_interest"] = None if power_interest == "clear" else power_interest
        if event_status is not None:
            values["event_status"] = event_status
        if milestone_status is not None:
            values["milestone_status"] = milestone_status
        if starts_on is not None:
            values["starts_on"] = starts_on
        if event_channel is not None:
            values["event_channel_id"] = None if event_channel == "clear" else event_channel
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
            power_interest=power_interest
            if power_interest is not None
            else (prior.power_interest if prior else None),
            event_status=event_status
            if event_status is not None
            else (prior.event_status if prior else None),
            milestone_status=milestone_status
            if milestone_status is not None
            else (prior.milestone_status if prior else None),
            starts_on=starts_on if starts_on is not None else (prior.starts_on if prior else None),
            event_channel_id=event_channel
            if event_channel is not None
            else (prior.event_channel_id if prior else None),
        )
        if prior:
            items[items.index(prior)] = update
        else:
            items.append(update)


def _task_due_on(raw: str | None) -> date | None:
    if raw is None:
        return None
    try:
        return date.fromisoformat(_trim(raw))
    except ValueError:
        if _key(raw) not in _WEEKDAYS:
            raise ValidationFailed("Use a weekday or a date in YYYY-MM-DD format.") from None
        today = datetime.now(UTC).date()
        return today + timedelta(days=(_WEEKDAYS.index(_key(raw)) - today.weekday()) % 7 or 7)


async def _edit_opportunity(
    ctx: WorkspaceContext,
    items: list[ChangeItem],
    item_id: UUID,
    name: str,
    field: str,
    value: str,
) -> bool:
    key = _key(_trim(field)).replace("_", " ")
    if key not in {*_OPPORTUNITY_NOTES, "champion", "economic buyer"}:
        return False
    # A record created earlier in these actions is not an opportunity (create_opportunity adds
    # those): its "Description" is one of its own fields.
    if _new_entity(items, name) is not None:
        return False
    matching = [
        item
        for item in items
        if isinstance(item, AddOpportunity) and _key(item.display_name) == _key(_trim(name))
    ]
    prior: AddOpportunity | EditOpportunity
    if matching:
        prior = matching[0]
    else:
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


def _event_date(raw: str, what: str = "event date") -> date:
    try:
        return date.fromisoformat(_trim(raw))
    except ValueError:
        raise ValidationFailed(f"Give the {what} as YYYY-MM-DD.") from None


async def _flagged_relationship(ctx: WorkspaceContext, flag: str) -> str | None:
    """The key of the only relationship type with ``flag`` (ownership, acyclic), if just one."""
    keys = [t.key for t in await list_relationship_types(ctx, False) if getattr(t, flag)]
    return keys[0] if len(keys) == 1 else None


async def _create_milestone(
    ctx: WorkspaceContext, items: list[ChangeItem], action: CreateMilestone, item_id: UUID
) -> None:
    types = [t for t in await list_node_types(ctx, False) if t.is_milestone]
    if action.entity_type is not None:
        types = [t for t in types if _key(action.entity_type) in (_key(t.label), _key(t.key))]
    if len(types) != 1:
        raise ValidationFailed(
            "This workspace has no single milestone type. An administrator can mark a node type "
            "as a milestone type in the node type settings.",
            code="milestone_not_enabled",
        )
    items.append(
        AddNode(
            id=item_id,
            action="create_node",
            rationale="Requested for review.",
            node=NodeDraft(
                node_type_key=types[0].key,
                display_name=action.title,
                starts_on=_event_date(action.target_date, "target date"),
                milestone_status=action.status,
                properties=_description(types[0], action.description),
                mode="active",
            ),
        )
    )
    if action.owner is not None:
        items.append(
            await _relationship(
                ctx,
                items,
                uuid5(item_id, "owner"),
                action.title,
                action.owner,
                await _flagged_relationship(ctx, "is_ownership"),
            )
        )
    depends = await _flagged_relationship(ctx, "is_acyclic")
    for index, other in enumerate(dict.fromkeys(action.depends_on)):
        items.append(
            await _relationship(
                ctx, items, uuid5(item_id, f"depends_on:{index}"), action.title, other, depends
            )
        )


def _description(node_type: NodeTypeOut, text: str | None) -> dict[str, PropertyInput]:
    """The built-in Description of an event or milestone, when given and the type still has it."""
    if not text or not any(
        p.key == "description" and p.datatype == "long_text" for p in node_type.properties
    ):
        return {}
    return {"description": ValueInput(state="value", value=text)}


async def _channel(ctx: WorkspaceContext, name: str) -> UUID:
    """An active event channel by name (case-insensitive); unknown names go back to Claude."""
    channels = [c for c in await list_channels(ctx) if not c.archived]
    match = [c for c in channels if _key(c.name) == _key(_trim(name))]
    if len(match) != 1:
        raise ValidationFailed(
            f"“{name}” is not an event channel of this workspace. Channels: "
            + (", ".join(c.name for c in channels) or "none"),
            code="unknown_channel",
        )
    return match[0].id


async def _create_event(
    ctx: WorkspaceContext, items: list[ChangeItem], action: CreateEvent, item_id: UUID
) -> None:
    event_types = [t for t in await list_node_types(ctx, False) if t.is_event]
    if action.entity_type is not None:
        event_types = [
            t for t in event_types if _key(action.entity_type) in (_key(t.label), _key(t.key))
        ]
    if len(event_types) != 1:
        raise ValidationFailed(
            "This workspace has no single event type. An administrator can mark a node type as "
            "an event type in the node type settings.",
            code="event_not_enabled",
        )
    items.append(
        AddNode(
            id=item_id,
            action="create_node",
            rationale="Requested for review.",
            node=NodeDraft(
                node_type_key=event_types[0].key,
                display_name=action.title,
                starts_on=_event_date(action.date),
                event_status=action.status,
                is_important=action.important,
                event_channel_id=await _channel(ctx, action.channel) if action.channel else None,
                properties=_description(event_types[0], action.description),
                mode="active",
            ),
        )
    )
    for index, other in enumerate(dict.fromkeys(action.involves)):
        items.append(
            await _relationship(
                ctx,
                items,
                uuid5(item_id, f"involves:{index}"),
                action.title,
                other,
                action.relationship_type,
            )
        )


async def _add_action(
    ctx: WorkspaceContext, items: list[ChangeItem], action: Action, item_id: UUID
) -> None:
    match action:
        case CreateEntity():
            found = closest_names(
                action.entity_type, await list_node_types(ctx, False), lambda t: [t.label, t.key]
            )
            if len(found) != 1:
                raise ValidationFailed(
                    f"“{action.entity_type}” is not one configured entity type. "
                    "Entity types: "
                    + ", ".join(record.label for record in await list_node_types(ctx, False)),
                    code="ambiguous_ontology",
                )
            if found[0].key == "opportunity":
                raise ValidationFailed("Use create_opportunity to add an opportunity.")
            # Events and milestones need a date, which this action can't carry: a record without
            # one would only be refused when the change set is applied.
            if found[0].is_event:
                raise ValidationFailed("Use create_event to add an event, with its date.")
            if found[0].is_milestone:
                raise ValidationFailed(
                    "Use create_milestone to add a milestone, with its target date."
                )
            items.append(
                AddNode(
                    id=item_id,
                    action="create_node",
                    rationale="Requested for review.",
                    node=NodeDraft(
                        node_type_key=found[0].key, display_name=action.name, mode="draft"
                    ),
                )
            )
        case RenameEntity():
            await _edit_fields(ctx, items, item_id, action.name, display_name=action.new_name)
        case Connect():
            items.append(
                await _relationship(
                    ctx, items, item_id, action.from_name, action.to_name, action.relationship_type
                )
            )
        case SetAttribute():
            if not await _edit_opportunity(
                ctx, items, item_id, action.name, action.attribute, action.value
            ):
                await _edit_fields(
                    ctx, items, item_id, action.name, attribute=(action.attribute, action.value)
                )
        case SetPowerInterest():
            await _edit_fields(ctx, items, item_id, action.name, power_interest=action.value)
        case AddToGroup():
            await _edit_fields(ctx, items, item_id, action.name, group=action.group)
        case CreateTask():
            items.append(
                AddTask(
                    id=item_id,
                    action="create_task",
                    title=action.title,
                    assignee=(await _target(ctx, items, action.assignee))[0]
                    if action.assignee
                    else None,
                    related=(await _target(ctx, items, action.related))[0]
                    if action.related
                    else None,
                    due_on=_task_due_on(action.due_on),
                )
            )
        case SetTaskStatus():
            matches = [
                task for task in await list_tasks(ctx) if _key(task.title) == _key(action.title)
            ]
            if len(matches) != 1:
                raise ValidationFailed(
                    f"No single active task is titled “{action.title}”. Use list_tasks."
                )
            items.append(
                EditTaskStatus(
                    id=item_id,
                    action="update_task_status",
                    task_id=matches[0].id,
                    version=matches[0].version,
                    status=action.status,
                )
            )
        case CreateEvent():
            await _create_event(ctx, items, action, item_id)
        case UpdateEvent():
            if action.status is None and action.date is None and action.channel is None:
                raise ValidationFailed(
                    "Say whether to confirm the event, move its date or set its channel."
                )
            channel: UUID | Literal["clear"] | None = None
            if action.channel is not None:
                channel = (
                    "clear"
                    if _key(action.channel) == "none"
                    else await _channel(ctx, action.channel)
                )
            await _edit_fields(
                ctx,
                items,
                item_id,
                action.name,
                event_status=action.status,
                starts_on=_event_date(action.date) if action.date else None,
                event_channel=channel,
            )
        case AddClientEntryAction():
            same = [
                e
                for e in await list_entries(ctx)
                if _plain_title(e.title) == _plain_title(action.title)
            ]
            if same:
                raise ValidationFailed(
                    f"The Client page already has a section “{same[0].title}”. Add the point to "
                    "it with edit_client_entry (its whole new text) instead of a second section.",
                    code="client_entry_exists",
                )
            items.append(
                AddClientEntryItem(
                    id=item_id,
                    action="create_client_entry",
                    rationale="Requested for review.",
                    title=action.title,
                    body=action.text,
                    claim_type=action.claim_type,
                )
            )
        case EditClientEntryAction():
            if action.new_title is None and action.text is None and action.claim_type is None:
                raise ValidationFailed("Say what to change: the title, the text or the claim type.")
            entries = await list_entries(ctx)
            matches = closest_names(action.entry_title, entries, lambda e: [e.title])
            if len(matches) != 1:
                titles = ", ".join(f"“{e.title}”" for e in entries) or "none yet"
                raise ValidationFailed(
                    "I couldn't identify one client entry (Client section) called "
                    f"“{action.entry_title}”. The sections are: {titles}. Pick the one the "
                    "information belongs to.",
                    code="client_entry_not_found",
                )
            entry = matches[0]
            if action.text is not None and len(entry.body) > MAX_CLIENT_TEXT:
                # Claude only sees a shortened copy, so a "whole new text" would drop the rest.
                raise ValidationFailed(
                    f"“{entry.title}” is too long to rewrite here. Change its title or claim "
                    "type, add a new entry, or edit the text on the Client page.",
                    code="client_entry_too_long",
                )
            items.append(
                EditClientEntryItem(
                    id=item_id,
                    action="update_client_entry",
                    rationale="Requested for review.",
                    entry_id=entry.id,
                    version=entry.version,
                    title=action.new_title,
                    body=action.text,
                    claim_type=action.claim_type,
                )
            )
        case AddNoteAction():
            ref, type_key = await _target(ctx, items, action.name)
            node_type = next(
                (t for t in await list_node_types(ctx, False) if t.key == type_key), None
            )
            if node_type is None or not node_type.has_notes:
                raise ValidationFailed(
                    f"Notes are not turned on for “{action.name}”'s type. An administrator can "
                    "turn them on in the node type settings.",
                    code="notes_not_enabled",
                )
            items.append(
                AddNodeNote(
                    id=item_id,
                    action="create_note",
                    rationale="Requested for review.",
                    node=ref,
                    body=action.text,
                    claim_type=action.claim_type,
                    personal=action.personal,
                    important=action.important,
                )
            )
        case CreateMilestone():
            await _create_milestone(ctx, items, action, item_id)
        case UpdateMilestone():
            if action.status is None and action.target_date is None:
                raise ValidationFailed("Say which status or target date to set.")
            await _edit_fields(
                ctx,
                items,
                item_id,
                action.name,
                milestone_status=action.status,
                starts_on=_event_date(action.target_date, "target date")
                if action.target_date
                else None,
            )
        case CreateOpportunity():
            if any(
                isinstance(item, AddOpportunity) and _key(item.display_name) == _key(action.name)
                for item in items
            ):
                raise ValidationFailed("Give each new opportunity a distinct name.")
            items.append(
                AddOpportunity(id=item_id, action="create_opportunity", display_name=action.name)
            )


def _receipt(change_set: ChangeSetOut) -> ProposalReceipt:
    return ProposalReceipt(
        change_set_id=change_set.id,
        fingerprint=change_set.fingerprint,
        title=change_set.title,
    )


async def stage_changes(
    ctx: WorkspaceContext, arguments: dict[str, object], request_id: UUID
) -> ProposalReceipt:
    """Validate, resolve names and stage one Change Set. Retries with the same request reuse it."""
    workspace = await get_workspace(ctx)
    if workspace.role not in ("admin", "editor"):
        raise ForbiddenAction("Your role cannot prepare changes. Ask an editor or administrator.")
    try:
        body = ProposeChanges.model_validate(arguments)
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(str(part) for part in err['loc'])}: {err['msg']}"
            for err in error.errors()[:5]
        )
        raise ValidationFailed(f"Invalid propose_changes input: {problems}") from None
    proposal_id = uuid5(NAMESPACE_URL, f"octopus/{workspace.id}/{ctx.user_id}/ai_chat/{request_id}")
    try:
        existing = await get_change_set(ctx, proposal_id)
    except NotFound:
        pass
    else:
        if existing.proposed_by != ctx.user_id or existing.source != "ai_command":
            raise NotFound()
        return _receipt(existing)
    items: list[ChangeItem] = []
    for index, action in enumerate(body.actions):
        try:
            await _add_action(ctx, items, action, uuid5(proposal_id, str(index)))
        except ValidationError:
            raise ValidationFailed(
                f"Action {index + 1} ({action.kind}) has an invalid name, group or value."
            ) from None
        except ValidationFailed as error:
            raise ValidationFailed(f"Action {index + 1} ({action.kind}): {error.detail}") from None
    try:
        command = Stage(
            body=StageIn(title=body.title, items=items),
            source="ai_command",
            proposal_id=proposal_id,
        )
    except ValidationError:
        raise ValidationFailed("The prepared changes are invalid.") from None
    result = await dispatch(ctx.model_copy(update={"origin": "ai"}), command, handle_stage)
    return _receipt(result.value)
