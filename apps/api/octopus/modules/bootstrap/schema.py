"""Build, reconcile and apply a bootstrap schema proposal."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterable
from hashlib import sha256
from typing import Any, ClassVar, Final, Literal
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.bootstrap.models import (
    MAX_EVIDENCE,
    OPPORTUNITY_KEY,
    OPPORTUNITY_LABELS,
    Extraction,
    GroupProposal,
    NodeTypeProposal,
    PropertyProposal,
    RelationshipTypeProposal,
    SchemaProposal,
    Span,
)
from octopus.modules.bootstrap.provider import Consolidation, SchemaScan
from octopus.modules.bootstrap.values import is_people_label, key, ref, singular
from octopus.modules.commands.bus import (
    Command,
    CommandResult,
    WorkspaceContext,
    dispatch_reviewed,
)
from octopus.modules.graph.groups import (
    DEFAULT_CATEGORY,
    POWER_INTEREST_CATEGORY,
    CreateGroup,
    CreateGroupCategory,
    GroupCategoryIn,
    GroupDefinitionIn,
    GroupDefinitionOut,
    category_id_by_name,
    create_group,
    create_group_category,
)
from octopus.modules.ontology.commands import (
    TITLE_KEYS,
    AddPropertyDef,
    CreateNodeType,
    CreateRelationshipType,
    UpdateNodeType,
    handle_add_property_def,
    handle_create_node_type,
    handle_create_relationship_type,
    handle_update_node_type,
)
from octopus.modules.ontology.queries import fetch_node_type
from octopus.modules.ontology.schemas import NodeTypeOut, OptionIn, RelationshipTypeOut
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.icons import ICON_KEYS

SOURCE = "bootstrap"


def locate(
    section: str, offset: int, quote: str, prefer: Callable[[str], bool] | None = None
) -> Span | None:
    """Find the quote in the section. Evidence is one line: when the model quotes a passage
    that spans lines (common in PDFs), the passage must still appear exactly, and the line
    kept is the first one `prefer` accepts, otherwise the longest."""
    quote = quote.strip()
    if not quote:
        return None
    position = section.find(quote)
    if position == -1:
        return None
    if "\n" not in quote:
        return Span(start=offset + position, end=offset + position + len(quote), quote=quote)
    lines = [line.strip() for line in quote.split("\n") if line.strip()]
    preferred = [line for line in lines if prefer is not None and prefer(line)]
    line = preferred[0] if preferred else max(lines, key=len)
    start = section.find(line, position)
    return Span(start=offset + start, end=offset + start + len(line), quote=line)


def _add_evidence(spans: list[Span], span: Span | None) -> None:
    if span is not None and len(spans) < MAX_EVIDENCE and span not in spans:
        spans.append(span)


def _node(proposal: SchemaProposal, label: str) -> NodeTypeProposal:
    type_ref = ref(label)
    for node in proposal.node_types:
        if node.ref == type_ref or key(singular(node.label)) == key(singular(label)):
            return node
    node = NodeTypeProposal(
        ref=type_ref, label=singular(label)[:120], has_power_interest=is_people_label(label)
    )
    proposal.node_types.append(node)
    return node


# Built-in kinds: each has one type per workspace, so the import never invents another.
EVENT_REF: Final = "event"
MILESTONE_REF: Final = "milestone"
_BUILT_IN: Final[dict[str, tuple[str, str]]] = {
    "event": (EVENT_REF, "Event"),
    "milestone": (MILESTONE_REF, "Milestone"),
    "opportunity": (OPPORTUNITY_KEY, "Opportunity"),
}
_NOTE_LABELS: Final = frozenset({"note", "comment", "remark", "meeting note", "observation"})


def _built_in_kind(label: str, kind: str) -> str | None:
    """Which built-in kind a scanned type stands for, if any."""
    if kind in _BUILT_IN:
        return kind
    label_key = key(singular(label))
    if label_key in ("event", "milestone"):
        return label_key
    if label_key in OPPORTUNITY_LABELS or key(label) in OPPORTUNITY_LABELS:
        return "opportunity"
    return None


def is_note_label(label: str) -> bool:
    """Notes are a feature of a type, never a type of their own."""
    return key(singular(label)) in _NOTE_LABELS or key(label) in _NOTE_LABELS


def _built_in(proposal: SchemaProposal, kind: str) -> NodeTypeProposal:
    type_ref, label = _BUILT_IN[kind]
    node = next((n for n in proposal.node_types if n.ref == type_ref), None)
    if node is None and kind == "event":
        node = next((n for n in proposal.node_types if n.is_event), None)
    if node is None and kind == "milestone":
        node = next((n for n in proposal.node_types if n.is_milestone), None)
    if node is None:
        node = NodeTypeProposal(ref=type_ref, label=label)
        proposal.node_types.append(node)
    node.is_event = kind == "event"
    node.is_milestone = kind == "milestone"
    return node


def add_scan(proposal: SchemaProposal, scan: SchemaScan, offset: int, section: str) -> int:
    """Merge one section's scan; returns the number of proposals whose quote did not verify.

    Events, milestones and opportunities go to their one built-in type, and note-like types
    are dropped: Claude never adds a second type for any of them.
    """
    excluded = 0
    aliases: dict[str, NodeTypeProposal] = {}
    for scanned in scan.node_types:
        if is_note_label(scanned.label):
            continue
        span = locate(section, offset, scanned.quote)
        if span is None:
            excluded += 1
            continue
        built_in = _built_in_kind(scanned.label, scanned.kind)
        node = _built_in(proposal, built_in) if built_in else _node(proposal, scanned.label)
        aliases[key(scanned.label)] = node
        node.mentions += 1
        node.has_power_interest = node.has_power_interest or scanned.is_person
        node.has_notes = node.has_notes or scanned.has_notes
        if not node.description and scanned.description:
            node.description = scanned.description
        _add_evidence(node.evidence, span)
        for prop in scanned.properties:
            prop_ref = ref(prop.label)
            if prop_ref in ("name", "description"):
                continue
            current = next((p for p in node.properties if p.ref == prop_ref), None)
            if current is None and len(node.properties) < 60:
                node.properties.append(
                    PropertyProposal(
                        ref=prop_ref,
                        label=prop.label,
                        datatype=prop.datatype,
                        options=list(dict.fromkeys(prop.options))[:200],
                    )
                )
            elif current is not None and current.datatype in ("single_select", "multi_select"):
                for option in prop.options:
                    if key(option) not in {key(o) for o in current.options}:
                        current.options.append(option)
        if node.icon is None and scanned.icon in ICON_KEYS:
            node.icon = scanned.icon
        if node.subtitle_ref is None and scanned.subtitle_property:
            wanted = ref(scanned.subtitle_property)
            if any(p.ref == wanted for p in node.properties):
                node.subtitle_ref = wanted
    for scanned in scan.relationship_types:
        if is_note_label(scanned.source_type) or is_note_label(scanned.target_type):
            continue
        span = locate(section, offset, scanned.quote)
        if span is None:
            excluded += 1
            continue
        source = aliases.get(key(scanned.source_type)) or _node(proposal, scanned.source_type)
        target = aliases.get(key(scanned.target_type)) or _node(proposal, scanned.target_type)
        rel_ref = ref(scanned.forward_label)
        rel = next((r for r in proposal.relationship_types if r.ref == rel_ref), None)
        if rel is None:
            rel = RelationshipTypeProposal(
                ref=rel_ref,
                label=scanned.label,
                forward_label=scanned.forward_label,
                inverse_label=None if scanned.symmetric else scanned.inverse_label,
                is_symmetric=scanned.symmetric,
            )
            proposal.relationship_types.append(rel)
        rel.mentions += 1
        _add_evidence(rel.evidence, span)
        if source.ref not in rel.source_refs:
            rel.source_refs.append(source.ref)
        if target.ref not in rel.target_refs:
            rel.target_refs.append(target.ref)
    for scanned in scan.groups:
        span = locate(section, offset, scanned.quote)
        if span is None:
            excluded += 1
            continue
        group_ref = ref(scanned.name)
        group = next((g for g in proposal.groups if g.ref == group_ref), None)
        if group is None:
            group = GroupProposal(ref=group_ref, name=scanned.name)
            proposal.groups.append(group)
        group.mentions += 1
        _add_evidence(group.evidence, span)
    return excluded


def consolidation_input(proposal: SchemaProposal) -> dict[str, Any]:
    labels = {node.ref: node.label for node in proposal.node_types}
    return {
        "node_types": [
            {
                "label": node.label,
                "description": node.description[:300],
                "mentions": node.mentions,
                "existing": node.existing_key is not None,
            }
            for node in proposal.node_types
        ],
        "relationship_types": [
            {
                "label": rel.forward_label,
                "from": [labels.get(r, r) for r in rel.source_refs],
                "to": [labels.get(r, r) for r in rel.target_refs],
                "mentions": rel.mentions,
            }
            for rel in proposal.relationship_types
        ],
    }


def _merge_node(proposal: SchemaProposal, source: NodeTypeProposal, into: NodeTypeProposal) -> None:
    into.mentions += source.mentions
    for span in source.evidence:
        _add_evidence(into.evidence, span)
    for prop in source.properties:
        if prop.ref not in {p.ref for p in into.properties} and len(into.properties) < 60:
            into.properties.append(prop)
    if not into.description:
        into.description = source.description
    into.has_power_interest = into.has_power_interest or source.has_power_interest
    into.has_notes = into.has_notes or source.has_notes
    if not (into.is_event or into.is_milestone):
        into.is_event, into.is_milestone = source.is_event, source.is_milestone
    into.subtitle_ref = into.subtitle_ref or source.subtitle_ref
    proposal.node_types.remove(source)
    for rel in proposal.relationship_types:
        rel.source_refs = list(
            dict.fromkeys(into.ref if r == source.ref else r for r in rel.source_refs)
        )
        rel.target_refs = list(
            dict.fromkeys(into.ref if r == source.ref else r for r in rel.target_refs)
        )


def _merge_rel(
    proposal: SchemaProposal, source: RelationshipTypeProposal, into: RelationshipTypeProposal
) -> None:
    into.mentions += source.mentions
    for span in source.evidence:
        _add_evidence(into.evidence, span)
    into.source_refs = list(dict.fromkeys([*into.source_refs, *source.source_refs]))[:20]
    into.target_refs = list(dict.fromkeys([*into.target_refs, *source.target_refs]))[:20]
    proposal.relationship_types.remove(source)


def apply_merges(
    proposal: SchemaProposal, merges: Consolidation, extractions: Iterable[Extraction] = ()
) -> None:
    """Apply model-suggested synonym merges between labels that are in the proposal."""
    renamed_types: dict[str, str] = {}
    renamed_rels: dict[str, str] = {}
    for merge in merges.merges:
        if key(merge.label) == key(merge.into):
            continue
        if merge.kind == "node_type":
            nodes = {key(n.label): n for n in proposal.node_types}
            source, into = nodes.get(key(merge.label)), nodes.get(key(merge.into))
            if source is None or into is None or source.existing_key is not None:
                continue
            if source.ref in (OPPORTUNITY_KEY, EVENT_REF, MILESTONE_REF):
                continue
            if (source.is_event, source.is_milestone) != (into.is_event, into.is_milestone):
                continue
            renamed_types[source.ref] = into.ref
            _merge_node(proposal, source, into)
        else:
            rels = {key(r.forward_label): r for r in proposal.relationship_types}
            source_rel, into_rel = rels.get(key(merge.label)), rels.get(key(merge.into))
            if source_rel is None or into_rel is None or source_rel.medpicc != into_rel.medpicc:
                continue
            renamed_rels[source_rel.ref] = into_rel.ref
            _merge_rel(proposal, source_rel, into_rel)
    _rename(extractions, renamed_types, renamed_rels)


def _rename(extractions: Iterable[Extraction], types: dict[str, str], rels: dict[str, str]) -> None:
    def final(mapping: dict[str, str], value: str) -> str:
        seen: set[str] = set()
        while value in mapping and value not in seen:
            seen.add(value)
            value = mapping[value]
        return value

    for extraction in extractions:
        for record in extraction.records:
            record.type_ref = final(types, record.type_ref)
        for link in extraction.links:
            link.relationship_ref = final(rels, link.relationship_ref)


def merge_same_relationships(proposal: SchemaProposal, extractions: Iterable[Extraction]) -> None:
    """One relationship type per forward label and target: ``account`` from contacts and from
    opportunities becomes a single type with two source types."""
    renamed: dict[str, str] = {}
    for rel in list(proposal.relationship_types):
        if rel not in proposal.relationship_types:
            continue
        for other in list(proposal.relationship_types):
            if (
                other is not rel
                and key(other.forward_label) == key(rel.forward_label)
                and set(other.target_refs) == set(rel.target_refs)
                and other.medpicc == rel.medpicc
                and other.is_symmetric == rel.is_symmetric
            ):
                renamed[other.ref] = rel.ref
                _merge_rel(proposal, other, rel)
    _rename(extractions, {}, renamed)


# Proposed fields that hold a person's job title (keys and normalised labels).
TITLE_LABELS: Final = frozenset(
    {"title", "job title", "jobtitle", "role", "position", "function", "job"}
)


def reconcile(
    proposal: SchemaProposal,
    node_types: list[NodeTypeOut],
    rel_types: list[RelationshipTypeOut],
    groups: list[GroupDefinitionOut],
) -> None:
    """Point proposals at types, properties and groups that already exist in the workspace."""
    by_label = {key(t.label): t for t in node_types} | {key(t.key): t for t in node_types}
    by_label |= {key(singular(t.label)): t for t in node_types}
    for node in proposal.node_types:
        found = (
            by_label.get(node.ref)
            or by_label.get(key(node.label))
            or by_label.get(key(singular(node.label)))
        )
        if node.ref == OPPORTUNITY_KEY:
            found = next((t for t in node_types if t.key == OPPORTUNITY_KEY), None)
        elif node.is_event:
            found = next((t for t in node_types if t.is_event), None) or found
        elif node.is_milestone:
            found = next((t for t in node_types if t.is_milestone), None) or found
        node.existing_key = found.key if found else None
        if found is None:
            for prop in node.properties:
                prop.existing_key = None
            continue
        props = {key(p.label): p for p in found.properties} | {
            key(p.key): p for p in found.properties
        }
        # On the built-in Person, a proposed job title or role is its Title, not a second field.
        title = (
            next((p for p in found.properties if p.id == found.secondary_display_property_id), None)
            if found.is_person
            else None
        )
        for prop in node.properties:
            match = props.get(key(prop.label)) or props.get(prop.ref)
            if (
                match is None
                and title is not None
                and (key(prop.label) in TITLE_LABELS or prop.ref in TITLE_KEYS)
            ):
                match = title
            prop.existing_key = match.key if match else None
            if match is not None:
                prop.datatype = match.datatype if match.datatype in _DATATYPES else prop.datatype  # type: ignore[assignment]
    labels = {key(r.forward_label): r for r in rel_types} | {key(r.label): r for r in rel_types}
    labels |= {r.key: r for r in rel_types}
    for rel in proposal.relationship_types:
        found_rel = (
            labels.get(key(rel.forward_label)) or labels.get(key(rel.label)) or labels.get(rel.ref)
        )
        rel.existing_key = found_rel.key if found_rel else None
    names = {key(g.name) for g in groups}
    for group in proposal.groups:
        group.exists = key(group.name) in names


_DATATYPES = frozenset(
    (
        "short_text",
        "long_text",
        "number",
        "percentage",
        "money",
        "boolean",
        "date",
        "single_select",
        "multi_select",
        "url",
    )
)


def fingerprint(proposal: SchemaProposal) -> str:
    raw = json.dumps(proposal.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
    return sha256(raw.encode()).hexdigest()


def check(proposal: SchemaProposal) -> list[str]:
    """Problems that block applying the proposal, in plain language."""
    problems: list[str] = []
    refs = [n.ref for n in proposal.node_types]
    if len(set(refs)) != len(refs):
        problems.append("Two node types share a reference. Rename one of them.")
    labels = [key(n.label) for n in proposal.node_types if n.include]
    if len(set(labels)) != len(labels):
        problems.append("Two selected node types have the same label.")
    included = {n.ref for n in proposal.node_types if n.include}
    new = [n for n in proposal.node_types if n.include and n.existing_key is None]
    if sum(n.is_event for n in new) > 1:
        problems.append("Keep one event type: Octopus files every event under it.")
    if sum(n.is_milestone for n in new) > 1:
        problems.append("Keep one milestone type: Octopus files every milestone under it.")
    for node in proposal.node_types:
        if not node.include:
            continue
        props = [key(p.label) for p in node.properties if p.include and not p.medpicc]
        if len(set(props)) != len(props):
            problems.append(f"{node.label} has two selected properties with the same label.")
        if node.is_event and node.is_milestone:
            problems.append(f"{node.label} can be an event type or a milestone type, not both.")
        if node.subtitle_ref is not None and not any(
            p.ref == node.subtitle_ref and p.include for p in node.properties
        ):
            problems.append(f"Choose a selected property to show under {node.label} names.")
        for prop in node.properties:
            if (
                prop.include
                and prop.datatype in ("single_select", "multi_select")
                and not prop.options
                and prop.existing_key is None
            ):
                problems.append(f"Add options for {node.label}: {prop.label}.")
    for rel in proposal.relationship_types:
        if not rel.include or rel.medpicc:
            continue
        missing = [r for r in (*rel.source_refs, *rel.target_refs) if r not in included]
        if not rel.source_refs or not rel.target_refs:
            problems.append(f"Choose source and target types for {rel.forward_label}.")
        elif missing and rel.existing_key is None:
            problems.append(
                f"{rel.forward_label} connects a type that is not selected. Select the type or "
                "leave the relationship out."
            )
        if not rel.is_symmetric and not rel.inverse_label:
            problems.append(f"Add an inverse label for {rel.forward_label}.")
    for group in proposal.groups:
        if group.include and not group.exists and len(group.name) > 80:
            problems.append(f"Shorten the group name {group.name[:40]}… to 80 characters.")
    groups = [key(g.name) for g in proposal.groups if g.include]
    if len(set(groups)) != len(groups):
        problems.append("Two selected groups have the same name.")
    return problems


def pending_changes(proposal: SchemaProposal) -> int:
    count = 0
    for node in proposal.node_types:
        if not node.include:
            continue
        count += node.existing_key is None
        count += sum(
            1 for p in node.properties if p.include and p.existing_key is None and p.medpicc is None
        )
    count += sum(
        1
        for r in proposal.relationship_types
        if r.include and r.existing_key is None and r.medpicc is None
    )
    count += sum(1 for g in proposal.groups if g.include and not g.exists)
    return count


class ApplySchema(Command):
    name: ClassVar[str] = "bootstrap.apply_schema"
    run_id: UUID
    version: int
    proposal: SchemaProposal
    next_phase: Literal["extracting", "staging"]


async def handle_apply_schema(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ApplySchema
) -> CommandResult:
    """Create the selected types, properties, relationship types and groups in one transaction.

    Each part runs as its own reviewed ontology or group command, so it is authorized for the
    approver, validated and audited exactly like the manual forms (source ``bootstrap``)."""
    ws = ctx.workspace_id
    assert ws is not None
    # Lock the run so two submissions cannot both apply the same proposal (the second sees the
    # new version and stops); the run advances in this same transaction.
    row = (
        (
            await session.execute(
                text(
                    "SELECT version, phase, proposal FROM bootstrap_run "
                    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": cmd.run_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if (
        row["version"] != cmd.version
        or row["phase"] != "schema_review"
        or fingerprint(SchemaProposal.model_validate(row["proposal"])) != fingerprint(cmd.proposal)
    ):
        raise VersionConflict("The import changed. Refresh and try again.")
    proposal = cmd.proposal.model_copy(deep=True)
    problems = check(proposal)
    if problems:
        raise ValidationFailed(" ".join(problems[:5]), code="invalid_proposal")
    type_ids: dict[str, UUID] = {}
    existing_types = {t.key: t for t in await _types(session, ws)}
    created: list[UUID] = []
    created_types: set[str] = set()

    async def run(command: Command, handler: Any) -> CommandResult:
        result = await dispatch_reviewed(session, ctx, command, handler, source=SOURCE)
        created.extend(result.target_ids)
        return result

    for node in proposal.node_types:
        if not node.include:
            continue
        if node.existing_key is not None:
            current = existing_types.get(node.existing_key)
            if current is None:
                raise ValidationFailed(f"The {node.label} type no longer exists. Analyze again.")
            type_ids[node.ref] = current.id
        else:
            result = await run(
                CreateNodeType(
                    key=OPPORTUNITY_KEY if node.ref == OPPORTUNITY_KEY else None,
                    label=node.label,
                    description=node.description or None,
                    has_power_interest=node.has_power_interest,
                    is_event=node.is_event,
                    is_milestone=node.is_milestone,
                    has_notes=node.has_notes,
                    icon=node.icon,
                ),
                handle_create_node_type,
            )
            type_ids[node.ref] = result.value.id
            node.existing_key = result.value.key
            created_types.add(node.ref)
        for prop in node.properties:
            if not prop.include or prop.existing_key is not None or prop.medpicc is not None:
                continue
            try:
                command = AddPropertyDef(
                    node_type_id=type_ids[node.ref],
                    label=prop.label,
                    datatype=prop.datatype,
                    is_personal_data=prop.is_personal_data,
                    options=[OptionIn(label=o) for o in prop.options]
                    if prop.datatype in ("single_select", "multi_select")
                    else None,
                    constraints={"currencies": [prop.currency]}
                    if prop.datatype == "money" and prop.currency
                    else None,
                )
            except ValidationError:
                raise ValidationFailed(f"Check the property {node.label}: {prop.label}.") from None
            added = (await run(command, handle_add_property_def)).value
            prop.existing_key = added.key
            if node.ref in created_types and prop.ref == node.subtitle_ref:
                # Show this property under the name on the graph (secondary display).
                current_type = await fetch_node_type(session, ws, type_ids[node.ref])
                await run(
                    UpdateNodeType(
                        node_type_id=type_ids[node.ref],
                        expected_version=current_type.version,
                        secondary_display_property_id=added.id,
                    ),
                    handle_update_node_type,
                )
    for rel in proposal.relationship_types:
        if not rel.include or rel.existing_key is not None or rel.medpicc is not None:
            continue
        rel.existing_key = (
            await run(
                CreateRelationshipType(
                    label=rel.label,
                    forward_label=rel.forward_label,
                    inverse_label=None if rel.is_symmetric else rel.inverse_label,
                    is_symmetric=rel.is_symmetric,
                    source_type_ids=[type_ids[r] for r in rel.source_refs],
                    target_type_ids=[type_ids[r] for r in rel.target_refs],
                ),
                handle_create_relationship_type,
            )
        ).value.key
    categories: dict[str, UUID] = {}
    for group in proposal.groups:
        if group.include and not group.exists:
            try:
                definition = GroupDefinitionIn(name=group.name, orientation=group.orientation)
            except ValidationError:
                raise ValidationFailed(f"Check the group name {group.name}.") from None
            # A spreadsheet column's values go into a category named after the column (so a
            # record keeps one value per column); other groups go into "Company". The types of
            # the records that hold them are added when the graph is created.
            name = (group.category or "").strip() or DEFAULT_CATEGORY
            if name.casefold() == POWER_INTEREST_CATEGORY.casefold():
                name = DEFAULT_CATEGORY
            if name.casefold() not in categories:
                found = await category_id_by_name(session, ws, name)
                if found is None:
                    created_category = await run(
                        CreateGroupCategory(body=GroupCategoryIn(name=name)),
                        create_group_category,
                    )
                    found = created_category.value.id
                assert found is not None
                categories[name.casefold()] = found
            category = categories[name.casefold()]
            await run(CreateGroup(definition=definition, category_id=category), create_group)
            group.exists = True
    await session.execute(
        text(
            "UPDATE bootstrap_run SET proposal = CAST(:proposal AS jsonb), phase = :phase, "
            "cursor = 0, version = version + 1, updated_at = now() "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "ws": ws,
            "id": cmd.run_id,
            "proposal": proposal.model_dump_json(),
            "phase": cmd.next_phase,
        },
    )
    return CommandResult(value=len(created), target_ids=[], audit=False)


async def _types(session: AsyncSession, ws: UUID) -> list[NodeTypeOut]:
    rows = await session.execute(
        text("SELECT id FROM node_type WHERE workspace_id = :ws AND archived_at IS NULL"),
        {"ws": ws},
    )
    return [await fetch_node_type(session, ws, row) for row in rows.scalars()]
