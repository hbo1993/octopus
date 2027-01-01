"""Entity commands (nodes and their claim-row property values).

Shared by every caller (HTTP now, AI tools later): validation comes from the compiled ontology
validator, authorization from the command bus. Rules:

* ``node.version`` increments on any change to the node or its values; ``expected_version`` is
  checked while the node row is locked ``FOR UPDATE``, which also serializes concurrent edits.
* Overwrite = supersede: a new active row is inserted and the old row becomes ``superseded``
  (``superseded_by_id``). Clear = the old row becomes ``archived``; unknown has no row.
* Unchanged values are no-ops. If nothing changes there is no version bump and no audit event.
* Audit ``field_keys`` hold property keys (and the reserved node-level names ``display_name``,
  ``lifecycle``, ``is_draft``, ``saved_as_draft``), never values.
* Save mode (plan M1.2 decision 1): ``active`` (default) rejects a write that would leave a
  required property unanswered with one ``missing_required`` error per key, before any write;
  ``draft`` is always accepted. Every write stores the intent ``saved_as_draft = mode == "draft"``
  and derives ``is_draft = saved_as_draft or not complete`` (the ontology recompute uses the same
  formula).
* Aliases (plan M1.3 decisions 3 and 4) are validated by name key (``octopus_name_key``, one SQL
  round trip): a repeated key, or one equal to the display name's, is ``duplicate_alias`` at the
  later ``["aliases", i]``. ``UpdateNode.aliases`` replaces the list (delete-all + insert) only when
  the key multiset changed. Audit records the field key ``aliases``, never alias text.
* ``graph.create_node`` runs ``find_possible_duplicates`` after validation and before any insert;
  candidates without ``acknowledge_duplicates`` are 409 ``confirmation_required``, code
  ``possible_duplicate``, with their IDs in ``conflicting_ids``.
* Temporal values (plan M1.4 decision 9): ``property_validity`` maps temporal property keys to
  a ``Validity``. A key that is no property is ``unknown_property``, a non-temporal one
  ``not_temporal``, and a validity with neither a value being written nor an active value
  ``validity_without_value`` (all at ``["property_validity", key]``, before any write). On update
  an omitted validity is copied from the current row; a changed validity alone supersedes the
  value (same value, new validity), audited under the property key.
* Relationship validity (decisions 3 and 6): create stores ``to_columns(validity)`` (omitted =
  unknown -> open; audited as ``validity`` only when given). ``graph.end_relationship`` sets a
  dated ``valid_to`` in place (audited as ``valid_to``): never a delete, the lifecycle stays
  ``active`` so the relationship remains in history and in as-of views.
* Relationship rules (decisions 7 and 8): create, update, restore and the node-restore cascade
  all go through ``graph/rules.py`` (endpoints, self-loop, context, cardinality, duplicates)
  under sorted advisory locks; there is no unique index any more (0016).
  ``graph.update_relationship`` corrects validity and context in place (audited as
  ``validity`` / ``context_node_id``; a no-op is not audited). ``graph.delete_relationship``
  needs ``confirm`` and deletes through ``octopus_delete_relationship``. A node that is the
  context of another relationship cannot be deleted (``node_used_as_context``).
* Claim input (plan M1.6 decision 2): ``CreateNode.claim`` / ``CreateRelationship.claim`` set
  ``claim_type`` and ``verification`` (default fact / unverified; ``assessment`` is
  ``assessment_not_allowed`` before any write); non-default values are audited by key.
  ``origin`` is never an input. A superseding value keeps its predecessor's ``claim_type`` and
  starts ``unverified``. Changing an existing claim is ``graph.update_claim`` (``graph/claims.py``).
"""

from __future__ import annotations

import hmac
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from typing import Any, ClassVar, Literal
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.channels import check_assignable_channel
from octopus.modules.graph.claims import check_claim_type, record_history
from octopus.modules.graph.evidence import evidence_counts, node_evidence
from octopus.modules.graph.groups import validate_groups
from octopus.modules.graph.history import change_kind, validity_json
from octopus.modules.graph.queries import (
    context_uses,
    fetch_node,
    fetch_relationship,
    find_possible_duplicates,
    impact_fingerprint,
    node_note_versions,
)
from octopus.modules.graph.rules import (
    Candidate,
    RelTypeRules,
    canonical,
    check_new_link_kinds,
    check_relationship_rules,
    load_rules,
    lock_nodes,
    lock_relationship_anchors,
)
from octopus.modules.graph.schemas import (
    DISPLAY_NAME_MAX,
    MAX_PARTICIPANTS,
    Aliases,
    ClaimIn,
    ClaimRef,
    DeletedNodeOut,
    DeletedRelationshipOut,
    DisplayName,
    EventChannelPatch,
    EventStatus,
    Fingerprint,
    GroupLabels,
    MilestoneStatus,
    ParticipantIn,
    PowerInterest,
    PowerInterestPatch,
    PropertyValidities,
    RelationshipTypeKeyStr,
)
from octopus.modules.graph.validity import (
    RANGE_ORDER_MSG,
    VALIDITY_COLUMNS_SQL,
    VALIDITY_PARAMS_SQL,
    DateBound,
    Validity,
    ValidityCols,
    cols_of,
    to_columns,
)
from octopus.modules.ontology.compiler import (
    CompiledType,
    PropertyInput,
    PropertyInputs,
    PropertyPatches,
    get_compiled,
    period_end,
)
from octopus.modules.tasks.service import create_event_task, has_event_task, sync_event_task
from octopus.modules.workspaces.queries import member_node_id
from octopus.platform.errors import (
    ConfirmationRequired,
    NotFound,
    ValidationFailed,
    VersionConflict,
)

type Parsed = dict[str, Any]  # {"state": ..., "value": ...} as validated by the compiler
type SaveMode = Literal["active", "draft"]


class CreateNode(Command):
    """``display_name=None`` is allowed for association types only (derived from participants).
    ``participants`` (association types only) are created with the node, atomically."""

    name: ClassVar[str] = "graph.create_node"
    starts_on: date | None = None
    node_type_key: str
    groups: GroupLabels = Field(default_factory=list)
    power_interest: PowerInterest | None = None
    event_status: EventStatus | None = None  # event types only; defaults to planned
    is_important: bool = False  # event types only
    event_channel_id: UUID | None = None  # event types only; an active channel of the workspace
    milestone_status: MilestoneStatus | None = None  # milestone types only; not_started
    display_name: DisplayName | None = None
    participants: list[ParticipantIn] = Field(
        default_factory=lambda: list[ParticipantIn](), max_length=MAX_PARTICIPANTS
    )
    properties: PropertyInputs = Field(default_factory=lambda: dict[str, PropertyInput]())
    mode: SaveMode = "active"
    aliases: Aliases = Field(default_factory=lambda: list[str]())
    claim: ClaimIn | None = None  # None = fact / unverified
    property_validity: PropertyValidities = Field(default_factory=lambda: dict[str, Validity]())
    acknowledge_duplicates: bool = False


class UpdateNode(Command):
    """``None`` for a property clears it to unknown; ``display_name=None`` keeps the name."""

    name: ClassVar[str] = "graph.update_node"
    groups: GroupLabels | None = None
    power_interest: PowerInterestPatch = None  # None keeps; "clear" empties
    event_status: EventStatus | None = None  # None keeps; event types only
    is_important: bool | None = None  # None keeps; event types only
    event_channel_id: EventChannelPatch = None  # None keeps; "clear" removes; event types only
    milestone_status: MilestoneStatus | None = None  # None keeps; milestone types only
    starts_on: date | None = None  # None keeps
    node_id: UUID
    expected_version: int
    display_name: DisplayName | None = None
    properties: PropertyPatches = Field(default_factory=lambda: dict[str, PropertyInput | None]())
    mode: SaveMode = "active"
    aliases: Aliases | None = None  # None keeps the list; a list replaces it
    property_validity: PropertyValidities = Field(default_factory=lambda: dict[str, Validity]())


class ArchiveNode(Command):
    name: ClassVar[str] = "graph.archive_node"
    node_id: UUID
    expected_version: int


class RestoreNode(Command):
    name: ClassVar[str] = "graph.restore_node"
    node_id: UUID
    expected_version: int


class DeleteNode(Command):
    """Hard delete for error correction (spec 5.9). Requires the impact preview's fingerprint."""

    name: ClassVar[str] = "graph.delete_node"
    node_id: UUID
    expected_version: int
    confirm_fingerprint: Fingerprint | None = None  # lowercase SHA-256 hex (ASCII by construction)


_DEFAULT_CLAIM = ClaimIn()


def _claim_in(claim: ClaimIn | None) -> ClaimIn:
    """The stated claim dimensions (default fact / unverified); ``assessment`` is rejected at
    ``["claim", "claim_type"]`` before any write."""
    claim = claim or _DEFAULT_CLAIM
    check_claim_type(claim.claim_type, ["claim", "claim_type"])
    return claim


def _claim_keys(claim: ClaimIn) -> list[str]:
    """Audit keys for non-default claim dimensions stated on create (keys only)."""
    return [
        k for k in ("claim_type", "verification") if getattr(claim, k) != getattr(_DEFAULT_CLAIM, k)
    ]


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


def _raw(inputs: dict[str, PropertyInput] | dict[str, PropertyInput | None]) -> dict[str, Any]:
    return {k: (None if v is None else v.model_dump()) for k, v in inputs.items()}


async def primary_display_key(session: AsyncSession, ws: UUID, node_type_id: UUID) -> str | None:
    """The key of the type's Display 1 field (kept equal to the record's name), if any."""
    return (
        await session.execute(
            text(
                "SELECT pd.key FROM node_type nt JOIN property_def pd "
                "ON pd.workspace_id = nt.workspace_id AND pd.id = nt.primary_display_property_id "
                "WHERE nt.workspace_id = :ws AND nt.id = :nt AND pd.deprecated_at IS NULL"
            ),
            {"ws": ws, "nt": node_type_id},
        )
    ).scalar_one_or_none()


def name_from_value(parsed: Any) -> str | None:
    """A Display 1 field value as a record name: the trimmed text, or None when there is none."""
    if not isinstance(parsed, dict) or parsed.get("state") != "value":
        return None
    value = parsed.get("value")
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()[:DISPLAY_NAME_MAX]


def _with_primary(raw: dict[str, Any], key: str | None, name: str | None) -> dict[str, Any]:
    """Copy a given name into the Display 1 field when the same request does not set the field."""
    if key is None or name is None or key in raw:
        return raw
    return {**raw, key: {"state": "value", "value": name}}


def _same(state: str, old: Any, new: Any) -> bool:
    if state != "value":
        return True
    if isinstance(old, list) and isinstance(new, list):  # multi_select: order is not meaning
        return sorted(old) == sorted(new)  # pyright: ignore[reportUnknownArgumentType]
    return bool(old == new)


def _check_save_mode(compiled: CompiledType, mode: SaveMode, answered: dict[str, Any]) -> None:
    """Active save: every required key must be answered (value, empty or none). Call before any
    write so a rejected save leaves nothing behind."""
    if mode == "active" and (errors := compiled.missing_required_errors(answered)):
        raise ValidationFailed(errors=errors)


async def _member_ids(session: AsyncSession, ws: UUID, compiled: CompiledType) -> frozenset[UUID]:
    """Current member user IDs (one query), only when a user_ref property needs them."""
    if not compiled.has_user_ref:
        return frozenset()
    rows = await session.execute(
        text("SELECT user_id FROM membership WHERE workspace_id = :ws"), {"ws": ws}
    )
    return frozenset(rows.scalars().all())


@dataclass(frozen=True)
class _Def:
    id: UUID
    is_temporal: bool = False


async def _defs(session: AsyncSession, ws: UUID, node_type_id: UUID) -> dict[str, _Def]:
    rows = (
        await session.execute(
            text(
                "SELECT pd.key, pd.id, pd.is_temporal "
                "FROM property_def pd "
                "WHERE pd.workspace_id = :ws AND pd.node_type_id = :nt "
                "AND pd.deprecated_at IS NULL"
            ),
            {"ws": ws, "nt": node_type_id},
        )
    ).all()
    return {r[0]: _Def(r[1], r[2]) for r in rows}


def _validity_error(key: str, code: str, msg: str) -> dict[str, Any]:
    return {"loc": ["property_validity", key], "code": code, "msg": msg}


def _check_property_validity(
    validity: dict[str, Validity],
    defs: dict[str, _Def],
    writing: dict[str, Any],
    active: dict[str, Any],
) -> None:
    """Validity keys must be temporal definitions with a value (written now or active, not
    cleared by this write). Call before any write; every error is reported."""
    errors: list[dict[str, Any]] = []
    for key in validity:
        if key not in defs:
            errors.append(_validity_error(key, "unknown_property", "Unknown property."))
        elif not defs[key].is_temporal:
            errors.append(
                _validity_error(key, "not_temporal", "This property does not carry dates.")
            )
        elif (writing.get(key) is None) and (key in writing or key not in active):
            errors.append(
                _validity_error(
                    key, "validity_without_value", "Dates need a value for this property."
                )
            )
    if errors:
        raise ValidationFailed(errors=errors)


_INSERT_VALUE = text(
    "INSERT INTO property_value (workspace_id, id, property_def_id, node_id, node_type_id, "  # noqa: S608
    "value_state, value, lifecycle, version, created_by, updated_by, asserted_by, "
    f"claim_type, origin, {VALIDITY_COLUMNS_SQL}) "
    "VALUES (:ws, :id, :def, :node, :node_type, :state, CAST(:value AS jsonb), "
    "CAST(:lifecycle AS claim_lifecycle), :version, :uid, :uid, :uid, "
    f"CAST(:claim_type AS claim_type), CAST(:origin AS claim_origin), {VALIDITY_PARAMS_SQL})"
)


async def _insert_value(
    session: AsyncSession,
    ctx: WorkspaceContext,
    node_id: UUID,
    node_type_id: UUID,
    definition: _Def,
    parsed: Parsed,
    *,
    lifecycle: str = "active",
    version: int = 1,
    validity: ValidityCols | None = None,
    claim_type: str = "fact",
) -> UUID:
    new_id = uuid4()
    await session.execute(
        _INSERT_VALUE,
        {
            "ws": ctx.workspace_id,
            "id": new_id,
            "def": definition.id,
            "node": node_id,
            "node_type": node_type_id,
            "state": parsed["state"],
            "value": json.dumps(parsed["value"]) if parsed["state"] == "value" else None,
            "lifecycle": lifecycle,
            "version": version,
            "uid": ctx.user_id,
            "claim_type": claim_type,
            "origin": ctx.claim_origin,
            **(validity or to_columns(None)).as_params(),
        },
    )
    return new_id


async def _name_keys(
    session: AsyncSession, display_name: str, aliases: list[str]
) -> tuple[str, list[str]]:
    """The display name's and each alias's name key, in input order (one round trip)."""
    row = (
        await session.execute(
            text(
                "SELECT octopus_name_key(:name), ARRAY(SELECT octopus_name_key(u.x) "
                "FROM unnest(CAST(:aliases AS text[])) WITH ORDINALITY AS u(x, i) ORDER BY u.i)"
            ),
            {"name": display_name, "aliases": aliases},
        )
    ).one()
    return row[0], list(row[1])


def _check_alias_keys(name_key: str, alias_keys: list[str]) -> None:
    """A key repeating the display name's or an earlier alias's is ``duplicate_alias`` at the
    later index. Nothing is dropped silently; call before any write."""
    seen = {name_key}
    errors: list[dict[str, Any]] = []
    for i, key in enumerate(alias_keys):
        if key in seen:
            errors.append(
                {
                    "loc": ["aliases", i],
                    "code": "duplicate_alias",
                    "msg": "This alias repeats the name or another alias.",
                }
            )
        seen.add(key)
    if errors:
        raise ValidationFailed(errors=errors)


async def _insert_aliases(
    session: AsyncSession, ctx: WorkspaceContext, node_id: UUID, aliases: list[str]
) -> None:
    if not aliases:
        return
    await session.execute(
        text(
            "INSERT INTO node_alias (workspace_id, node_id, alias, created_by) "
            "SELECT :ws, :n, a, :uid FROM unnest(CAST(:aliases AS text[])) AS a"
        ),
        {"ws": _ws(ctx), "n": node_id, "aliases": aliases, "uid": ctx.user_id},
    )


async def sync_primary_display(
    session: AsyncSession, ctx: WorkspaceContext, node_type_id: UUID
) -> list[UUID]:
    """Make every record of the type agree with its Display 1 field, once, when the field is chosen:
    a record with a text value takes it as its name (the old name goes to history); a record
    without one gets its name copied into the field. Returns the records changed."""
    ws = _ws(ctx)
    key = await primary_display_key(session, ws, node_type_id)
    if key is None:
        return []
    definition = (await _defs(session, ws, node_type_id))[key]
    rows = (
        (
            await session.execute(
                text(
                    "SELECT n.id, n.display_name, n.version, pv.value_state, pv.value "
                    "FROM node n LEFT JOIN property_value pv ON pv.workspace_id = n.workspace_id "
                    "AND pv.node_id = n.id AND pv.property_def_id = :def "
                    "AND pv.lifecycle = 'active' "
                    "WHERE n.workspace_id = :ws AND n.node_type_id = :nt "
                    "ORDER BY n.id FOR UPDATE OF n"
                ),
                {"ws": ws, "nt": node_type_id, "def": definition.id},
            )
        )
        .mappings()
        .all()
    )
    changed: list[UUID] = []
    for row in rows:
        name = name_from_value({"state": row["value_state"], "value": row["value"]})
        if name is not None and name != row["display_name"]:
            await session.execute(
                text(
                    "UPDATE node SET display_name = :name, version = version + 1, "
                    "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
                ),
                {"name": name, "uid": ctx.user_id, "ws": ws, "id": row["id"]},
            )
            await _record_change(
                session,
                ctx,
                ClaimRef(kind="node", id=row["id"]),
                prior={"display_name": row["display_name"]},
                field_keys=["display_name"],
                target_version=row["version"],
            )
            changed.append(row["id"])
        elif row["value_state"] is None:
            await _insert_value(
                session,
                ctx,
                row["id"],
                node_type_id,
                definition,
                {"state": "value", "value": row["display_name"]},
            )
            changed.append(row["id"])
    return changed


async def handle_create_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateNode
) -> CommandResult:
    ws = _ws(ctx)
    claim = _claim_in(cmd.claim)
    nt = (
        (
            await session.execute(
                text(
                    "SELECT id, archived_at, is_association, has_power_interest, is_event, "
                    "is_milestone FROM node_type "
                    "WHERE workspace_id = :ws AND key = :k FOR SHARE"
                ),
                {"ws": ws, "k": cmd.node_type_key},
            )
        )
        .mappings()
        .one_or_none()
    )
    if nt is None:
        raise NotFound()
    if nt["archived_at"] is not None:
        raise ValidationFailed("Node type is archived", code="node_type_archived")
    if not nt["is_association"]:
        _check_plain_create(cmd)
    if cmd.power_interest is not None and not nt["has_power_interest"]:
        _power_interest_not_enabled()
    event_status = _event_status_on_create(cmd, is_event=nt["is_event"])
    if cmd.is_important and not nt["is_event"]:
        raise _not_event("is_important")
    if cmd.event_channel_id is not None:
        if not nt["is_event"]:
            raise _not_event("event_channel_id")
        await check_assignable_channel(session, ws, cmd.event_channel_id)
    milestone_status = _milestone_status_on_create(cmd, is_milestone=nt["is_milestone"])
    compiled = await get_compiled(session, ws, nt["id"])
    primary = await primary_display_key(session, ws, nt["id"])
    raw = _raw(cmd.properties)
    # Display 1: the field's value is the name; a name given without it fills the field.
    from_field = name_from_value(raw.get(primary)) if primary else None
    parsed = compiled.validate_inputs(
        _with_primary(raw, primary, cmd.display_name),
        mode="draft",
        member_ids=await _member_ids(session, ws, compiled),
    )
    _check_save_mode(compiled, cmd.mode, parsed)
    roles = await _resolve_participants(session, ws, nt["id"], cmd.participants)
    display_name = from_field or await _display_name(session, ws, cmd, roles)
    _check_alias_keys(*await _name_keys(session, display_name, cmd.aliases))
    defs = await _defs(session, ws, nt["id"])
    _check_property_validity(cmd.property_validity, defs, dict(parsed), {})
    if not cmd.acknowledge_duplicates and (
        candidates := await find_possible_duplicates(
            session, ws, nt["id"], [display_name, *cmd.aliases]
        )
    ):
        raise ConfirmationRequired(
            "Possible duplicate: review the existing entities or create anyway",
            code="possible_duplicate",
            conflicting_ids=[str(c.id) for c in candidates],
        )

    node_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO node (workspace_id, id, node_type_id, display_name, is_draft, "
            "saved_as_draft, created_by, updated_by, asserted_by, claim_type, "
            "verification, origin, groups, starts_on, power_interest, event_status, is_important, "
            "event_channel_id, "
            "milestone_status, milestone_status_changed_at, milestone_status_changed_by) "
            "VALUES (:ws, :id, :nt, :name, :draft, :saved, "
            ":uid, :uid, :uid, CAST(:claim_type AS claim_type), "
            "CAST(:verification AS claim_verification), CAST(:origin AS claim_origin), "
            "CAST(:groups AS text[]), :starts_on, :power_interest, :event_status, :is_important, "
            ":event_channel_id, :milestone_status, "
            "CASE WHEN CAST(:milestone_status AS text) IS NULL THEN NULL "
            "ELSE now() END, CASE WHEN CAST(:milestone_status AS text) IS NULL THEN NULL "
            "ELSE CAST(:uid AS uuid) END)"
        ),
        {
            "milestone_status": milestone_status,
            "starts_on": cmd.starts_on,
            "power_interest": cmd.power_interest,
            "event_status": event_status,
            "is_important": cmd.is_important,
            "event_channel_id": cmd.event_channel_id,
            "groups": await validate_groups(session, ws, nt["id"], cmd.groups),
            "ws": ws,
            "id": node_id,
            "nt": nt["id"],
            "name": display_name,
            "draft": cmd.mode == "draft" or not compiled.is_complete(parsed),
            "saved": cmd.mode == "draft",
            "uid": ctx.user_id,
            "claim_type": claim.claim_type,
            "verification": claim.verification,
            "origin": ctx.claim_origin,
        },
    )
    for key, value in sorted(parsed.items()):
        assert value is not None  # create inputs cannot be None
        await _insert_value(
            session,
            ctx,
            node_id,
            nt["id"],
            defs[key],
            value.model_dump(),
            validity=to_columns(cmd.property_validity.get(key)),
        )
    await _insert_aliases(session, ctx, node_id, cmd.aliases)
    rel_ids = await _create_participants(session, ctx, node_id, cmd.participants, roles)
    task_ids: list[UUID] = []
    if event_status == "planned":
        # One "Confirm: ..." task per planned event, in this transaction (manual and AI alike).
        task_ids.append(
            await create_event_task(
                session,
                ws,
                event_id=node_id,
                event_title=display_name,
                event_date=cmd.starts_on,
                assignee_id=await member_node_id(session, ws, ctx.user_id),
            )
        )
    return CommandResult(
        value=await fetch_node(session, ws, node_id),
        target_ids=[node_id, *rel_ids, *task_ids],
        field_keys=[
            "display_name",
            *_claim_keys(claim),
            *(["aliases"] if cmd.aliases else []),
            *(["participants"] if cmd.participants else []),
            *sorted(parsed),
        ]
        + (["groups"] if cmd.groups else [])
        + (["power_interest"] if cmd.power_interest else [])
        + (["starts_on"] if cmd.starts_on else [])
        + (["event_status"] if event_status else [])
        + (["is_important"] if cmd.is_important else [])
        + (["event_channel"] if cmd.event_channel_id else [])
        + (["milestone_status"] if milestone_status else [])
        + (["confirmation_task"] if task_ids else []),
    )


# --- Associations (plan M1.4 decision 10) ---------------------------------------------------


@dataclass(frozen=True)
class _Role:
    relationship_type_id: UUID
    display_slot: int | None


def _power_interest_not_enabled() -> None:
    msg = "This node type does not have power / interest."
    raise ValidationFailed(
        msg,
        code="power_interest_not_enabled",
        errors=[{"loc": ["power_interest"], "code": "power_interest_not_enabled", "msg": msg}],
    )


async def _check_power_interest_enabled(
    session: AsyncSession, ws: UUID, node_type_id: UUID
) -> None:
    enabled = (
        await session.execute(
            text("SELECT has_power_interest FROM node_type WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": node_type_id},
        )
    ).scalar_one()
    if not enabled:
        _power_interest_not_enabled()


async def _type_kind(session: AsyncSession, ws: UUID, node_type_id: UUID) -> tuple[bool, bool]:
    """``(is_event, is_milestone)`` of a node type."""
    row = (
        await session.execute(
            text(
                "SELECT is_event, is_milestone FROM node_type WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": node_type_id},
        )
    ).one()
    return bool(row[0]), bool(row[1])


def _milestone_status_on_create(cmd: CreateNode, *, is_milestone: bool) -> MilestoneStatus | None:
    """Milestones need a target date and start not started unless a person states otherwise."""
    if not is_milestone:
        if cmd.milestone_status is not None:
            raise _event_error(
                "milestone_status",
                "milestone_not_enabled",
                "This node type is not a milestone type.",
            )
        return None
    if cmd.starts_on is None:
        raise _event_error(
            "starts_on", "milestone_date_required", "Give the milestone a target date."
        )
    return cmd.milestone_status or "not_started"


def _event_error(loc: str, code: str, msg: str) -> ValidationFailed:
    return ValidationFailed(msg, code=code, errors=[{"loc": [loc], "code": code, "msg": msg}])


def _not_event(loc: str) -> ValidationFailed:
    return _event_error(loc, "event_not_enabled", "This node type is not an event type.")


def _event_status_on_create(cmd: CreateNode, *, is_event: bool) -> EventStatus | None:
    """Events need a business date and start planned unless stated; other types take no status."""
    if not is_event:
        if cmd.event_status is not None:
            raise _event_error(
                "event_status", "event_not_enabled", "This node type is not an event type."
            )
        return None
    if cmd.starts_on is None:
        raise _event_error("starts_on", "event_date_required", "Give the event a date.")
    return cmd.event_status or "planned"


def _check_plain_create(cmd: CreateNode) -> None:
    """A non-association type takes no participants and needs a display name."""
    if cmd.participants:
        msg = "Only association types take participants."
        raise ValidationFailed(
            msg,
            code="not_an_association",
            errors=[{"loc": ["participants"], "code": "not_an_association", "msg": msg}],
        )
    if cmd.display_name is None:
        raise ValidationFailed(
            errors=[{"loc": ["display_name"], "code": "required", "msg": "Field is required."}]
        )


async def _resolve_participants(
    session: AsyncSession, ws: UUID, node_type_id: UUID, participants: list[ParticipantIn]
) -> dict[str, _Role]:
    """The type's roles by key; every given role must be one (``unknown_participant_role``).
    Participant nodes are locked ``FOR SHARE`` (node rows before any advisory lock)."""
    if not participants:
        return {}
    rows = await session.execute(
        text(
            "SELECT role_key, relationship_type_id, display_slot FROM association_participant_def "
            "WHERE workspace_id = :ws AND node_type_id = :nt"
        ),
        {"ws": ws, "nt": node_type_id},
    )
    roles = {r[0]: _Role(r[1], r[2]) for r in rows.all()}
    errors = [
        {
            "loc": ["participants", i, "role_key"],
            "code": "unknown_participant_role",
            "msg": "This association type has no such participant role.",
        }
        for i, p in enumerate(participants)
        if p.role_key not in roles
    ]
    if errors:
        raise ValidationFailed(code="unknown_participant_role", errors=errors)
    await lock_nodes(session, ws, [p.node_id for p in participants])
    return roles


def _name_required(msg: str) -> ValidationFailed:
    return ValidationFailed(
        msg,
        code="display_name_required",
        errors=[{"loc": ["display_name"], "code": "display_name_required", "msg": msg}],
    )


async def _display_name(
    session: AsyncSession, ws: UUID, cmd: CreateNode, roles: dict[str, _Role]
) -> str:
    """The display name. An omitted name is derived once from the end 1 and
    end 2 participants."""
    if cmd.display_name is not None:
        return cmd.display_name
    ends = [
        [p.node_id for p in cmd.participants if roles[p.role_key].display_slot == slot]
        for slot in (1, 2)
    ]
    if any(len(e) != 1 for e in ends):
        raise _name_required(
            "Enter a name, or choose exactly one participant for each end of the association."
        )
    rows = (
        await session.execute(
            text("SELECT id, display_name FROM node WHERE workspace_id = :ws AND id = ANY(:ids)"),
            {"ws": ws, "ids": [ends[0][0], ends[1][0]]},
        )
    ).all()
    by_id = {r[0]: r[1] for r in rows}
    first, second = by_id[ends[0][0]], by_id[ends[1][0]]
    name = f"{first} \u2013 {second}"
    if len(name) > DISPLAY_NAME_MAX:
        raise _name_required("The participants' names are too long to combine; enter a name.")
    return name


def _at_participant(exc: ValidationFailed, index: int) -> ValidationFailed:
    """A rule violation of participant ``index``, reported at ``["participants", i, "node_id"]``
    with its code and extras (``conflicting_ids``, ``scope``, ...) kept."""
    extra = dict(exc.extra)
    code = extra.get("code")
    extra["errors"] = [
        {
            "loc": ["participants", index, "node_id"],
            "code": code or "invalid",
            "msg": exc.detail or "This participant breaks a relationship rule.",
        }
    ]
    return ValidationFailed(exc.detail, **extra)


async def _create_participants(
    session: AsyncSession,
    ctx: WorkspaceContext,
    node_id: UUID,
    participants: list[ParticipantIn],
    roles: dict[str, _Role],
) -> list[UUID]:
    """One relationship per participant (the association is the source), through the shared rule
    checker: all anchors locked once in sorted order, then check and insert in input order, so
    later participants see earlier ones (cardinality and duplicates apply among them too)."""
    if not participants:
        return []
    ws = _ws(ctx)
    rules: dict[UUID, RelTypeRules] = {}
    items: list[tuple[int, RelTypeRules, Candidate]] = []
    for i, p in enumerate(participants):
        type_id = roles[p.role_key].relationship_type_id
        if type_id not in rules:
            rules[type_id] = await load_rules(session, ws, type_id=type_id)
        rt = rules[type_id]
        if rt.archived:
            raise _at_participant(_type_archived(), i)
        items.append((i, rt, Candidate(node_id, p.node_id, None, to_columns(None))))
    await lock_relationship_anchors(session, ws, [(rt, c) for _, rt, c in items])
    rel_ids: list[UUID] = []
    for i, rt, c in items:
        try:
            await check_relationship_rules(session, ws, rt, c)
            await check_new_link_kinds(session, ws, rt, c)
        except ValidationFailed as exc:
            raise _at_participant(exc, i) from None
        rel_ids.append(await _insert_relationship(session, ctx, rt, c))
    return rel_ids


async def _locked_node(
    session: AsyncSession, ws: UUID, node_id: UUID, expected: int
) -> dict[str, Any]:
    row = (
        (
            await session.execute(
                text(
                    "SELECT id, node_type_id, display_name, lifecycle, version, is_draft, "
                    "saved_as_draft, archive_batch_id, groups, power_interest, event_status, "
                    "is_important, event_channel_id, milestone_status, starts_on "
                    "FROM node WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": node_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != expected:
        raise VersionConflict(current_version=row["version"])
    return dict(row)


async def _active_values(
    session: AsyncSession, ws: UUID, node_id: UUID
) -> dict[str, dict[str, Any]]:
    rows = (
        (
            await session.execute(
                text(
                    "SELECT pv.id, pv.property_def_id, pv.value_state, pv.value, pv.version, "
                    "pv.claim_type::text AS claim_type, "
                    "pv.valid_from, pv.valid_from_precision, pv.valid_from_status, "
                    "pv.valid_to, pv.valid_to_precision, pv.valid_to_status, "
                    "pd.key FROM property_value pv JOIN property_def pd "
                    "ON pd.workspace_id = pv.workspace_id AND pd.id = pv.property_def_id "
                    "WHERE pv.workspace_id = :ws AND pv.node_id = :n AND pv.lifecycle = 'active' "
                    "AND pd.deprecated_at IS NULL FOR UPDATE OF pv"
                ),
                {"ws": ws, "n": node_id},
            )
        )
        .mappings()
        .all()
    )
    return {r["key"]: dict(r) for r in rows}


async def _apply(
    session: AsyncSession,
    ctx: WorkspaceContext,
    node_id: UUID,
    node_type_id: UUID,
    key: str,
    current: dict[str, Any] | None,
    wanted: Parsed | None,
    definition: _Def,
    validity: Validity | None = None,
) -> bool:
    """Apply one property change; returns True if anything changed.

    For a temporal definition the validity is part of the claim: ``validity=None`` keeps the
    current row's (unknown -> open for a new row); a different validity with the same value
    still supersedes. Non-temporal values keep the column defaults."""
    if wanted is None:  # clear to unknown
        if current is None:
            return False
        await _set_lifecycle(session, ctx, current["id"], "archived", None)
        return True
    if not definition.is_temporal:
        new_cols = to_columns(None)
    elif validity is not None:
        new_cols = to_columns(validity)
    else:
        new_cols = cols_of(current) if current is not None else to_columns(None)
    if (
        current is not None
        and current["value_state"] == wanted["state"]
        and _same(wanted["state"], current["value"], wanted.get("value"))
        and (not definition.is_temporal or cols_of(current) == new_cols)
    ):
        return False
    if current is None:
        await _insert_value(
            session,
            ctx,
            node_id,
            node_type_id,
            definition,
            wanted,
            validity=new_cols,
        )
        return True
    # Supersede. The active-row unique index and the superseded<->superseded_by_id CHECK/FK
    # cannot both hold at once, so: insert the new row parked as archived, retire the old row
    # pointing at it, then activate the new row (all in this transaction).
    new_id = await _insert_value(
        session,
        ctx,
        node_id,
        node_type_id,
        definition,
        wanted,
        lifecycle="archived",
        version=current["version"] + 1,
        validity=new_cols,
        # Plan M1.6 decision 2: the successor keeps the claim type; verification resets to
        # unverified (new content has not been checked) and last_confirmed_at stays null.
        claim_type=current["claim_type"],
    )
    await _set_lifecycle(session, ctx, current["id"], "superseded", new_id)
    await _set_lifecycle(session, ctx, new_id, "active", None)
    return True


async def _set_lifecycle(
    session: AsyncSession,
    ctx: WorkspaceContext,
    value_id: UUID,
    lifecycle: str,
    superseded_by: UUID | None,
) -> None:
    await session.execute(
        text(
            "UPDATE property_value SET lifecycle = CAST(:lc AS claim_lifecycle), "
            "superseded_by_id = :sup, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = :id"
        ),
        {"lc": lifecycle, "sup": superseded_by, "uid": ctx.user_id, "ws": _ws(ctx), "id": value_id},
    )


async def _record_change(
    session: AsyncSession,
    ctx: WorkspaceContext,
    ref: ClaimRef,
    *,
    prior: dict[str, Any],
    field_keys: list[str],
    target_version: int,
    validity: ValidityCols | None = None,
) -> None:
    """One ``superseded`` / ``corrected`` history row for an in-place edit (``graph.history``)."""
    ws = _ws(ctx)
    has_evidence = bool((await evidence_counts(session, ws, [ref])).get(ref))
    await record_history(
        session,
        ws,
        ctx.user_id,
        ref,
        change=change_kind(has_evidence=has_evidence, validity=validity),
        prior=prior,
        field_keys=field_keys,
        target_version=target_version,
    )


async def handle_update_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateNode
) -> CommandResult:
    ws = _ws(ctx)
    node = await _locked_node(session, ws, cmd.node_id, cmd.expected_version)
    if node["lifecycle"] == "archived":
        raise ValidationFailed("Node is archived", code="node_archived")
    compiled: CompiledType = await get_compiled(session, ws, node["node_type_id"])
    active = await _active_values(session, ws, cmd.node_id)
    primary = await primary_display_key(session, ws, node["node_type_id"])
    raw = _raw(cmd.properties)
    if cmd.display_name is not None and cmd.display_name != node["display_name"]:
        raw = _with_primary(raw, primary, cmd.display_name)  # a rename updates the Display 1 field
    parsed = compiled.validate_inputs(
        raw,
        existing={k: v["value"] for k, v in active.items()},
        mode="draft",
        member_ids=await _member_ids(session, ws, compiled),
    )
    answered: dict[str, Any] = {**active, **parsed}
    for key, value in parsed.items():
        if value is None:
            answered.pop(key)
    _check_save_mode(compiled, cmd.mode, answered)
    new_name: str = node["display_name"] if cmd.display_name is None else cmd.display_name
    if primary is not None and primary in parsed:
        # Display 1: a new field value renames the record (clearing the field keeps the name).
        field = parsed[primary]
        new_name = name_from_value(None if field is None else field.model_dump()) or new_name
    renamed = new_name != node["display_name"]
    aliases_changed = False
    if cmd.aliases is not None or renamed:
        rows = (
            await session.execute(
                text(
                    "SELECT alias, octopus_name_key(alias) FROM node_alias "
                    "WHERE workspace_id = :ws AND node_id = :n"
                ),
                {"ws": ws, "n": cmd.node_id},
            )
        ).all()
        current_texts = [str(row[0]) for row in rows]
        current_keys = [str(row[1]) for row in rows]
        if cmd.aliases is not None:
            name_key, keys = await _name_keys(session, new_name, cmd.aliases)
            _check_alias_keys(name_key, keys)  # name keys validate; exact text detects change
            aliases_changed = sorted(cmd.aliases) != sorted(current_texts)
        else:
            name_key, _ = await _name_keys(session, new_name, [])
            if name_key in current_keys:  # a rename onto a kept alias would duplicate it
                raise ValidationFailed(
                    errors=[
                        {
                            "loc": ["display_name"],
                            "code": "duplicate_alias",
                            "msg": "This name is already one of the aliases.",
                        }
                    ]
                )
    defs = await _defs(session, ws, node["node_type_id"])
    _check_property_validity(cmd.property_validity, defs, dict(parsed), active)

    changed: list[str] = []
    for key in sorted(set(parsed) | set(cmd.property_validity)):
        if key in parsed:
            value = parsed[key]
            wanted = None if value is None else value.model_dump()
        else:  # validity alone: the same value, re-asserted with new dates
            wanted = {"state": active[key]["value_state"], "value": active[key]["value"]}
        if await _apply(
            session,
            ctx,
            cmd.node_id,
            node["node_type_id"],
            key,
            active.get(key),
            wanted,
            defs[key],
            cmd.property_validity.get(key),
        ):
            changed.append(key)
            if wanted is None:
                active.pop(key)
            else:
                active[key] = {**wanted, "value_state": wanted["state"]}
    if aliases_changed:
        assert cmd.aliases is not None
        await session.execute(
            text("DELETE FROM node_alias WHERE workspace_id = :ws AND node_id = :n"),
            {"ws": ws, "n": cmd.node_id},
        )
        await _insert_aliases(session, ctx, cmd.node_id, cmd.aliases)
    saved = cmd.mode == "draft"
    draft = saved or not compiled.is_complete(active)
    redrafted = draft != node["is_draft"]
    intent = saved != node["saved_as_draft"]
    groups = (
        node["groups"]
        if cmd.groups is None
        else await validate_groups(
            session, ws, node["node_type_id"], cmd.groups, previous=node["groups"]
        )
    )
    groups_changed = groups != node["groups"]
    power_interest = node["power_interest"]
    if cmd.power_interest is not None:
        # Clearing needs the flag too: with it off the value is hidden, and must not be lost unseen.
        await _check_power_interest_enabled(session, ws, node["node_type_id"])
        power_interest = None if cmd.power_interest == "clear" else cmd.power_interest
    power_interest_changed = power_interest != node["power_interest"]
    is_event, is_milestone = await _type_kind(session, ws, node["node_type_id"])
    starts_on = node["starts_on"] if cmd.starts_on is None else cmd.starts_on
    starts_on_changed = starts_on != node["starts_on"]
    event_status = node["event_status"]
    if cmd.event_status is not None:
        if not is_event:
            raise _event_error(
                "event_status", "event_not_enabled", "This node type is not an event type."
            )
        event_status = cmd.event_status
    if is_event and event_status is None:
        event_status = "planned"  # the type became an event type after this node was created
    event_status_changed = event_status != (
        node["event_status"] or ("planned" if is_event else None)
    )
    is_important = node["is_important"]
    if cmd.is_important is not None:
        if not is_event and cmd.is_important:
            raise _not_event("is_important")
        is_important = cmd.is_important
    important_changed = is_important != node["is_important"]
    event_channel_id = node["event_channel_id"]
    if cmd.event_channel_id is not None:
        # Clearing needs an event type too: on other types the stored value is hidden.
        if not is_event:
            raise _not_event("event_channel_id")
        wanted = None if cmd.event_channel_id == "clear" else cmd.event_channel_id
        if wanted is not None and wanted != event_channel_id:
            await check_assignable_channel(session, ws, wanted)  # kept as is when unchanged
        event_channel_id = wanted
    channel_changed = event_channel_id != node["event_channel_id"]
    # Only a person's explicit choice sets the status: linked events never change it.
    milestone_status = node["milestone_status"]
    if cmd.milestone_status is not None:
        if not is_milestone:
            raise _event_error(
                "milestone_status",
                "milestone_not_enabled",
                "This node type is not a milestone type.",
            )
        milestone_status = cmd.milestone_status
    milestone_status_changed = milestone_status != (
        node["milestone_status"] or ("not_started" if is_milestone else None)
    )
    if not (
        changed
        or renamed
        or redrafted
        or intent
        or aliases_changed
        or groups_changed
        or power_interest_changed
        or starts_on_changed
        or event_status_changed
        or important_changed
        or channel_changed
        or milestone_status_changed
    ):
        return CommandResult(
            value=await fetch_node(session, ws, cmd.node_id), target_ids=[cmd.node_id], audit=False
        )
    await session.execute(
        text(
            "UPDATE node SET display_name = :name, is_draft = :draft, saved_as_draft = :saved, "
            "groups = CAST(:groups AS text[]), power_interest = :power_interest, "
            "starts_on = :starts_on, event_status = :event_status, is_important = :is_important, "
            "event_channel_id = :event_channel_id, milestone_status = :milestone_status, "
            "milestone_status_changed_at = CASE WHEN :ms_changed THEN now() "
            "ELSE milestone_status_changed_at END, "
            "milestone_status_changed_by = CASE WHEN :ms_changed THEN CAST(:uid AS uuid) "
            "ELSE milestone_status_changed_by END, version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "milestone_status": milestone_status,
            "ms_changed": milestone_status_changed,
            "name": new_name,
            "groups": groups,
            "power_interest": power_interest,
            "starts_on": starts_on,
            "event_status": event_status if is_event else node["event_status"],
            "is_important": is_important,
            "event_channel_id": event_channel_id,
            "draft": draft,
            "saved": saved,
            "uid": ctx.user_id,
            "ws": ws,
            "id": cmd.node_id,
        },
    )
    if renamed:
        await _record_change(
            session,
            ctx,
            ClaimRef(kind="node", id=cmd.node_id),
            prior={"display_name": node["display_name"]},
            field_keys=["display_name"],
            target_version=node["version"],
        )
    task_ids: list[UUID] = []
    if is_event and (starts_on_changed or event_status_changed):
        task_id = await sync_event_task(
            session,
            ws,
            cmd.node_id,
            event_date=starts_on,
            status=event_status,
            status_changed=event_status_changed,
        )
        if task_id is not None:
            task_ids.append(task_id)
        elif event_status == "planned" and not await has_event_task(session, ws, cmd.node_id):
            task_ids.append(  # planned again (or newly an event) without a task yet
                await create_event_task(
                    session,
                    ws,
                    event_id=cmd.node_id,
                    event_title=new_name,
                    event_date=starts_on,
                    assignee_id=await member_node_id(session, ws, ctx.user_id),
                )
            )
    return CommandResult(
        value=await fetch_node(session, ws, cmd.node_id),
        target_ids=[cmd.node_id, *task_ids],
        field_keys=(["display_name"] if renamed else [])
        + (["aliases"] if aliases_changed else [])
        + (["groups"] if groups_changed else [])
        + (["power_interest"] if power_interest_changed else [])
        + (["starts_on"] if starts_on_changed else [])
        + (["event_status"] if event_status_changed else [])
        + (["is_important"] if important_changed else [])
        + (["event_channel"] if channel_changed else [])
        + (["milestone_status"] if milestone_status_changed else [])
        + (["confirmation_task"] if task_ids else [])
        + changed
        + (["is_draft"] if redrafted else [])
        + (["saved_as_draft"] if intent else []),
    )


async def _set_archived(
    session: AsyncSession, ctx: WorkspaceContext, node_id: UUID, expected: int, archive: bool
) -> CommandResult:
    """Archive cascade and restore by batch (plan M1.3 decision 1).

    Archive: one fresh batch ID for the node and every *active* incident relationship.
    Restore: the node, then each relationship of its batch: back to active when the other
    endpoint is active, otherwise moved into the other endpoint's batch so it returns when that
    node is restored. Relationships archived on their own (no batch) stay archived. A
    relationship type archived meanwhile does not block the restore (no new instance is made).

    Lock order: the node ``FOR UPDATE``, then its incident relationships ``FOR UPDATE`` in ``id``
    order, then (restore only) the other endpoints ``FOR SHARE`` in ``id`` order, so a concurrent
    archive of a neighbour is either fully seen or fully waited for.
    """
    ws = _ws(ctx)
    node = await _locked_node(session, ws, node_id, expected)
    if (node["lifecycle"] == "archived") == archive:
        raise ValidationFailed(
            "Node is already archived" if archive else "Node is not archived",
            code="node_archived" if archive else "node_not_archived",
        )
    params = {"uid": ctx.user_id, "ws": ws, "n": node_id}
    changed: list[UUID] = []
    if archive:
        batch = uuid4()
        await session.execute(
            text(
                "UPDATE node SET lifecycle = 'archived', archived_at = now(), "
                "archive_batch_id = :b, version = version + 1, updated_at = now(), "
                "updated_by = :uid WHERE workspace_id = :ws AND id = :n"
            ),
            params | {"b": batch},
        )
        rels = await _incident_for_update(session, ws, node_id, "r.lifecycle = 'active'", {})
        changed = [r["id"] for r in rels]
        await _rels_set(session, ctx, changed, "archived", batch)
    else:
        batch = node["archive_batch_id"]
        await session.execute(
            text(
                "UPDATE node SET lifecycle = 'active', archived_at = NULL, "
                "archive_batch_id = NULL, version = version + 1, updated_at = now(), "
                "updated_by = :uid WHERE workspace_id = :ws AND id = :n"
            ),
            params,
        )
        rels = (
            []
            if batch is None
            else await _incident_for_update(
                session, ws, node_id, "r.archive_batch_id = :b", {"b": batch}
            )
        )
        others = {r["other_id"] for r in rels if r["other_id"] != node_id}
        ends = {
            row[0]: (row[1], row[2])
            for row in (
                await session.execute(
                    text(
                        "SELECT id, lifecycle, archive_batch_id FROM node "
                        "WHERE workspace_id = :ws AND id = ANY(:ids) ORDER BY id FOR SHARE"
                    ),
                    {"ws": ws, "ids": sorted(others, key=str)},
                )
            ).all()
        }
        moved: dict[UUID, list[UUID]] = {}
        for r in rels:
            other = r["other_id"]
            if other == node_id or ends[other][0] == "active":
                changed.append(r["id"])
                continue
            other_batch = ends[other][1]
            if other_batch is None:
                # An archived neighbour without a batch (archived outside the cascade): give it
                # a fresh one so the relationship returns when that node is restored. Never move
                # a relationship to a NULL batch. Bookkeeping only: no version bump, not audited.
                other_batch = uuid4()
                await session.execute(
                    text(
                        "UPDATE node SET archive_batch_id = :b "
                        "WHERE workspace_id = :ws AND id = :id"
                    ),
                    {"b": other_batch, "ws": ws, "id": other},
                )
                ends[other] = (ends[other][0], other_batch)
            moved.setdefault(other_batch, []).append(r["id"])
        await _reactivate(session, ctx, changed)
        for other_batch, ids in moved.items():
            # Bookkeeping only (lifecycle unchanged): no version bump and not audited.
            await session.execute(
                text(
                    "UPDATE relationship SET archive_batch_id = :b "
                    "WHERE workspace_id = :ws AND id = ANY(:ids)"
                ),
                {"b": other_batch, "ws": ws, "ids": ids},
            )
    return CommandResult(
        value=await fetch_node(session, ws, node_id),
        target_ids=[node_id, *changed],
        field_keys=["lifecycle"],
    )


async def _reactivate(session: AsyncSession, ctx: WorkspaceContext, ids: list[UUID]) -> None:
    """Restore cascade (plan M1.4 decision 8): every anchor of every relationship is locked
    first, then each is checked by the shared rule checker and reactivated in ``id`` order, so
    the batch is also checked against itself. Any violation fails the whole command (the
    transaction rolls back: nothing is restored). An archived type or context does not block
    (no new instance is made; existing references are kept)."""
    if not ids:
        return
    ws = _ws(ctx)
    rows = (
        (
            await session.execute(
                text(
                    "SELECT id, relationship_type_id, source_id, target_id, context_node_id, "  # noqa: S608
                    f"{VALIDITY_COLUMNS_SQL} FROM relationship "
                    "WHERE workspace_id = :ws AND id = ANY(:ids) ORDER BY id"
                ),
                {"ws": ws, "ids": ids},
            )
        )
        .mappings()
        .all()
    )
    rules = {
        type_id: await load_rules(session, ws, type_id=type_id)
        for type_id in sorted({r["relationship_type_id"] for r in rows}, key=str)
    }
    items = [(rules[r["relationship_type_id"]], _candidate(r)) for r in rows]
    # Documented order (graph/rules.py): every endpoint and context FOR SHARE, then the anchors.
    await lock_nodes(
        session,
        ws,
        [i for _, c in items for i in (c.source_id, c.target_id, c.context_node_id)],
    )
    await lock_relationship_anchors(session, ws, items)
    for row, (rt, candidate) in zip(rows, items, strict=True):
        await check_relationship_rules(
            session, ws, rt, candidate, exclude=row["id"], context_is_new=False
        )
        await _rels_set(session, ctx, [row["id"]], "active", None)


async def _incident_for_update(
    session: AsyncSession, ws: UUID, node_id: UUID, where: str, extra: dict[str, Any]
) -> list[dict[str, Any]]:
    """Incident relationships matching ``where`` (a fixed literal), locked in ``id`` order."""
    rows = (
        await session.execute(
            text(
                "SELECT r.id, r.version, CASE WHEN r.source_id = :n THEN r.target_id "  # noqa: S608
                "ELSE r.source_id END AS other_id FROM relationship r "
                "WHERE r.workspace_id = :ws AND (r.source_id = :n OR r.target_id = :n) "
                f"AND {where} ORDER BY r.id FOR UPDATE"
            ),
            {"ws": ws, "n": node_id, **extra},
        )
    ).mappings()
    return [dict(r) for r in rows.all()]


async def _rels_set(
    session: AsyncSession,
    ctx: WorkspaceContext,
    ids: list[UUID],
    lifecycle: Literal["active", "archived"],
    batch: UUID | None,
) -> None:
    if not ids:
        return
    await session.execute(
        text(
            "UPDATE relationship SET lifecycle = CAST(:lc AS claim_lifecycle), "
            "archived_at = CASE WHEN :archive THEN now() END, archive_batch_id = :b, "
            "version = version + 1, updated_at = now(), updated_by = :uid "
            "WHERE workspace_id = :ws AND id = ANY(:ids)"
        ),
        {
            "lc": lifecycle,
            "archive": lifecycle == "archived",
            "b": batch,
            "uid": ctx.user_id,
            "ws": _ws(ctx),
            "ids": ids,
        },
    )


async def handle_archive_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveNode
) -> CommandResult:
    return await _set_archived(session, ctx, cmd.node_id, cmd.expected_version, True)


async def handle_restore_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RestoreNode
) -> CommandResult:
    return await _set_archived(session, ctx, cmd.node_id, cmd.expected_version, False)


async def handle_delete_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: DeleteNode
) -> CommandResult:
    """Delete a node, its values and every incident relationship (any lifecycle).

    Under the node's ``FOR UPDATE`` lock (which blocks new relationships to it, and new uses of
    it as a context) and with the incident relationships locked in ``id`` order, a node that is
    the context of another relationship is refused (422 ``node_used_as_context`` with up to 10
    ``conflicting_ids``: nothing changes silently), then the impact fingerprint is recomputed;
    only an exact match with the confirmed preview deletes, through ``octopus_delete_node`` (the
    app role has no DELETE grant), which also deletes the linked evidence left without a link.
    Audit: the node and relationship IDs, no field keys.
    """
    ws = _ws(ctx)
    node = await _locked_node(session, ws, cmd.node_id, cmd.expected_version)
    if cmd.confirm_fingerprint is None:
        raise ConfirmationRequired(
            "Review the impact preview before deleting", code="preview_required"
        )
    rels = await _incident_for_update(session, ws, cmd.node_id, "TRUE", {})
    if used := await context_uses(session, ws, cmd.node_id):
        raise ValidationFailed(
            "This entity is the context of other relationships; change or delete them first",
            code="node_used_as_context",
            conflicting_ids=[str(i) for i in used],
        )
    # Attaching evidence takes FOR KEY SHARE on the owning nodes, which this node's FOR UPDATE
    # lock excludes: the links read here are exactly the ones the delete removes.
    link_ids, _ = await node_evidence(session, ws, cmd.node_id)
    # Lock the notes too, so none is added or edited between this check and the delete.
    await session.execute(
        text("SELECT 1 FROM node_note WHERE workspace_id = :ws AND node_id = :n FOR UPDATE"),
        {"ws": ws, "n": cmd.node_id},
    )
    notes = await node_note_versions(session, ws, cmd.node_id)
    current = impact_fingerprint(
        cmd.node_id, node["version"], [(r["id"], r["version"]) for r in rels], link_ids, notes
    )
    if not hmac.compare_digest(current, cmd.confirm_fingerprint):
        raise ConfirmationRequired("The entity changed since the preview", code="preview_stale")
    # Deleting a planned event answers its confirmation task: there is nothing left to confirm.
    closed = list(
        (
            await session.execute(
                text(
                    "UPDATE task SET status = 'done', version = version + 1 "
                    "WHERE workspace_id = :ws AND event_id = :n "
                    "AND status IN ('open', 'in_progress') RETURNING id"
                ),
                {"ws": ws, "n": cmd.node_id},
            )
        ).scalars()
    )
    deleted: list[UUID] = (
        await session.execute(text("SELECT octopus_delete_node(:n)"), {"n": cmd.node_id})
    ).scalar_one()
    if sorted(deleted, key=str) != sorted((r["id"] for r in rels), key=str):
        raise RuntimeError("delete removed a different relationship set than was locked")
    return CommandResult(
        value=DeletedNodeOut(id=cmd.node_id, deleted_relationship_ids=deleted),
        target_ids=[cmd.node_id, *deleted, *(n for n, _ in notes), *closed],
        field_keys=["task_status"] if closed else [],
    )


# --- Relationships -------------------------------------------------------------------------


class CreateRelationship(Command):
    name: ClassVar[str] = "graph.create_relationship"
    relationship_type_key: RelationshipTypeKeyStr
    source_id: UUID
    target_id: UUID
    validity: Validity | None = None  # None = unknown start, open end
    context_node_id: UUID | None = None
    claim: ClaimIn | None = None  # None = fact / unverified


class EndRelationship(Command):
    """It stopped being true: a dated end set in place (never a delete or an archive)."""

    name: ClassVar[str] = "graph.end_relationship"
    relationship_id: UUID
    expected_version: int
    valid_to: DateBound


class UpdateRelationship(Command):
    """Correct in place. Only fields in ``model_fields_set`` change; ``context_node_id=None``
    clears the context. ``validity`` must not be ``None`` when given (the HTTP model rejects it)."""

    name: ClassVar[str] = "graph.update_relationship"
    relationship_id: UUID
    expected_version: int
    validity: Validity | None = None
    context_node_id: UUID | None = None


class DeleteRelationship(Command):
    """Hard delete for error correction (it was never true). Needs ``confirm=True``."""

    name: ClassVar[str] = "graph.delete_relationship"
    relationship_id: UUID
    expected_version: int
    confirm: bool = False


class ArchiveRelationship(Command):
    name: ClassVar[str] = "graph.archive_relationship"
    relationship_id: UUID
    expected_version: int


class RestoreRelationship(Command):
    name: ClassVar[str] = "graph.restore_relationship"
    relationship_id: UUID
    expected_version: int


def _type_archived() -> ValidationFailed:
    return ValidationFailed("Relationship type is archived", code="relationship_type_archived")


async def _insert_relationship(
    session: AsyncSession,
    ctx: WorkspaceContext,
    rt: RelTypeRules,
    c: Candidate,
    claim: ClaimIn = _DEFAULT_CLAIM,
) -> UUID:
    """Insert a checked candidate."""
    ws = _ws(ctx)
    rel_id = uuid4()
    await session.execute(
        text(
            "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, "  # noqa: S608
            "target_id, context_node_id, created_by, updated_by, asserted_by, "
            f"claim_type, verification, origin, {VALIDITY_COLUMNS_SQL}) "
            "VALUES (:ws, :id, :rt, :s, :t, :ctx, :uid, :uid, :uid, "
            "CAST(:claim_type AS claim_type), CAST(:verification AS claim_verification), "
            "CAST(:origin AS claim_origin), "
            f"{VALIDITY_PARAMS_SQL})"
        ),
        {
            "ws": ws,
            "id": rel_id,
            "rt": rt.id,
            "s": c.source_id,
            "t": c.target_id,
            "ctx": c.context_node_id,
            "uid": ctx.user_id,
            "claim_type": claim.claim_type,
            "verification": claim.verification,
            "origin": ctx.claim_origin,
            **c.validity.as_params(),
        },
    )
    return rel_id


async def handle_create_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateRelationship
) -> CommandResult:
    ws = _ws(ctx)
    claim = _claim_in(cmd.claim)
    rt = await load_rules(session, ws, key=cmd.relationship_type_key)
    await lock_nodes(session, ws, [cmd.source_id, cmd.target_id, cmd.context_node_id])
    if rt.archived:
        raise _type_archived()
    source, target = canonical(rt, cmd.source_id, cmd.target_id)
    validity = cmd.validity
    if validity is None:
        # A new link to or from an event starts on the event's date (the source's when both
        # endpoints are events); an explicit validity is never overridden. A future event is
        # left unknown: a start in the future would hide the link from today's view.
        event_day = await _event_start(session, ws, cmd.source_id, cmd.target_id)
        if event_day is not None:
            validity = Validity.model_validate(
                {"from": {"date": event_day, "precision": "day"}, "to": {"status": "open"}}
            )
    candidate = Candidate(source, target, cmd.context_node_id, to_columns(validity))
    await lock_relationship_anchors(session, ws, [(rt, candidate)])
    await check_relationship_rules(session, ws, rt, candidate)
    await check_new_link_kinds(session, ws, rt, candidate)
    rel_id = await _insert_relationship(session, ctx, rt, candidate, claim)
    return CommandResult(
        value=await fetch_relationship(session, ws, rel_id),
        target_ids=[rel_id],
        field_keys=(["validity"] if validity is not None else [])
        + (["context_node_id"] if cmd.context_node_id is not None else [])
        + _claim_keys(claim),
    )


_EVENT_STARTS = text(
    "SELECT n.id, n.starts_on FROM node n JOIN node_type t "
    "ON t.workspace_id = n.workspace_id AND t.id = n.node_type_id "
    "WHERE n.workspace_id = :ws AND n.id IN (:a, :b) AND t.is_event "
    "AND n.starts_on IS NOT NULL AND n.starts_on <= current_date"
)


async def _event_start(
    session: AsyncSession, ws: UUID, source_id: UUID, target_id: UUID
) -> date | None:
    """The date (today or earlier) of the event among a link's endpoints: the source's first,
    then the target's."""
    rows = (await session.execute(_EVENT_STARTS, {"ws": ws, "a": source_id, "b": target_id})).all()
    days: dict[UUID, date] = {row[0]: row[1] for row in rows}
    return days.get(source_id) or days.get(target_id)


_REL_FOR_UPDATE = text(
    "SELECT id, relationship_type_id, source_id, target_id, context_node_id, lifecycle, "  # noqa: S608
    f"version, {VALIDITY_COLUMNS_SQL} FROM relationship "
    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
)


async def _locked_relationship(
    session: AsyncSession, ws: UUID, relationship_id: UUID, expected: int
) -> dict[str, Any]:
    """The relationship ``FOR UPDATE``; ``NotFound`` (missing or foreign) or a version conflict."""
    row = (
        (await session.execute(_REL_FOR_UPDATE, {"ws": ws, "id": relationship_id}))
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != expected:
        raise VersionConflict(current_version=row["version"])
    return dict(row)


def _candidate(row: Mapping[Any, Any]) -> Candidate:
    return Candidate(row["source_id"], row["target_id"], row["context_node_id"], cols_of(row))


async def handle_update_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateRelationship
) -> CommandResult:
    """Correct validity and/or context in place (type and endpoints are immutable: retargeting
    is delete plus create). Reruns the rule checker excluding the row itself; a no-op writes no
    audit event. Audit: the field keys ``validity`` and ``context_node_id``, never values."""
    ws = _ws(ctx)
    row = await _locked_relationship(session, ws, cmd.relationship_id, cmd.expected_version)
    if row["lifecycle"] == "archived":
        raise ValidationFailed("Relationship is archived", code="relationship_archived")
    fields = cmd.model_fields_set
    current = _candidate(row)
    cols = current.validity
    if "validity" in fields:
        if cmd.validity is None:
            raise ValidationFailed(
                errors=[
                    {"loc": ["body", "validity"], "code": "required", "msg": "Field is required."}
                ]
            )
        cols = to_columns(cmd.validity)
    context = cmd.context_node_id if "context_node_id" in fields else current.context_node_id
    changed = (["validity"] if cols != current.validity else []) + (
        ["context_node_id"] if context != current.context_node_id else []
    )
    if not changed:
        return CommandResult(
            value=await fetch_relationship(session, ws, cmd.relationship_id),
            target_ids=[cmd.relationship_id],
            audit=False,
        )
    rt = await load_rules(session, ws, type_id=row["relationship_type_id"])
    candidate = Candidate(current.source_id, current.target_id, context, cols)
    await lock_nodes(session, ws, [candidate.source_id, candidate.target_id, context])
    await lock_relationship_anchors(session, ws, [(rt, candidate)])
    await check_relationship_rules(
        session,
        ws,
        rt,
        candidate,
        exclude=cmd.relationship_id,
        context_is_new=context != current.context_node_id,
    )
    prior: dict[str, Any] = {}
    if "validity" in changed:
        prior["validity"] = validity_json(row)
    if "context_node_id" in changed:
        prior["context_node_id"] = current.context_node_id
    await _record_change(
        session,
        ctx,
        ClaimRef(kind="relationship", id=cmd.relationship_id),
        prior=prior,
        field_keys=changed,
        target_version=row["version"],
        validity=current.validity,
    )
    await session.execute(
        text(
            "UPDATE relationship SET context_node_id = :ctx, valid_from = :valid_from, "
            "valid_from_precision = :valid_from_precision, valid_from_status = :valid_from_status, "
            "valid_to = :valid_to, valid_to_precision = :valid_to_precision, "
            "valid_to_status = :valid_to_status, version = version + 1, updated_at = now(), "
            "updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "ctx": context,
            **cols.as_params(),
            "uid": ctx.user_id,
            "ws": ws,
            "id": cmd.relationship_id,
        },
    )
    return CommandResult(
        value=await fetch_relationship(session, ws, cmd.relationship_id),
        target_ids=[cmd.relationship_id],
        field_keys=changed,
    )


async def handle_delete_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: DeleteRelationship
) -> CommandResult:
    """Delete one relationship (any lifecycle) through ``octopus_delete_relationship`` (the app
    role has no DELETE grant). The preview is the relationship as read at ``expected_version``,
    so ``If-Match`` is the fingerprint; without ``confirm`` it is 409 ``confirmation_required``,
    code ``preview_required``. Audit: the relationship ID, no field keys."""
    ws = _ws(ctx)
    await _locked_relationship(session, ws, cmd.relationship_id, cmd.expected_version)
    if not cmd.confirm:
        raise ConfirmationRequired(
            "Confirm that this relationship was never true before deleting it",
            code="preview_required",
        )
    deleted: bool = (
        await session.execute(
            text("SELECT octopus_delete_relationship(:r)"), {"r": cmd.relationship_id}
        )
    ).scalar_one()
    if not deleted:
        raise RuntimeError("delete removed no row although the relationship was locked")
    return CommandResult(
        value=DeletedRelationshipOut(id=cmd.relationship_id),
        target_ids=[cmd.relationship_id],
        field_keys=[],
    )


async def handle_end_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: EndRelationship
) -> CommandResult:
    """Set a dated end on an active relationship whose end is not yet known.

    The row is locked ``FOR UPDATE`` (version check, then state, then order against the stored
    start). An already known end is ``relationship_already_ended`` (a correction is an edit, not
    a second end); an archived relationship is ``relationship_archived``. Unknown -> dated and
    open -> dated are both accepted. ``valid_to`` is stored as its period's last day."""
    ws = _ws(ctx)
    row = (
        (
            await session.execute(
                text(
                    f"SELECT id, lifecycle, version, {VALIDITY_COLUMNS_SQL} "  # noqa: S608
                    "FROM relationship WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": cmd.relationship_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    if row["version"] != cmd.expected_version:
        raise VersionConflict(current_version=row["version"])
    if row["lifecycle"] == "archived":
        raise ValidationFailed("Relationship is archived", code="relationship_archived")
    if row["valid_to_status"] == "known":
        raise ValidationFailed(
            "This relationship already has an end; correct it instead",
            code="relationship_already_ended",
        )
    end = period_end(cmd.valid_to.date, cmd.valid_to.precision)
    if row["valid_from_status"] == "known" and row["valid_from"] > end:
        raise ValidationFailed(
            RANGE_ORDER_MSG,
            code="range_order",
            errors=[{"loc": ["body", "valid_to"], "code": "range_order", "msg": RANGE_ORDER_MSG}],
        )
    await record_history(
        session,
        ws,
        ctx.user_id,
        ClaimRef(kind="relationship", id=cmd.relationship_id),
        change="ended",
        prior={"validity": validity_json(row)},
        field_keys=["valid_to"],
        target_version=row["version"],
    )
    await session.execute(
        text(
            "UPDATE relationship SET valid_to = :end, valid_to_precision = :precision, "
            "valid_to_status = 'known', version = version + 1, updated_at = now(), "
            "updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "end": end,
            "precision": cmd.valid_to.precision,
            "uid": ctx.user_id,
            "ws": ws,
            "id": cmd.relationship_id,
        },
    )
    return CommandResult(
        value=await fetch_relationship(session, ws, cmd.relationship_id),
        target_ids=[cmd.relationship_id],
        field_keys=["valid_to"],
    )


async def _set_relationship_archived(
    session: AsyncSession,
    ctx: WorkspaceContext,
    relationship_id: UUID,
    expected: int,
    archive: bool,
) -> CommandResult:
    ws = _ws(ctx)
    row = await _locked_relationship(session, ws, relationship_id, expected)
    if (row["lifecycle"] == "archived") == archive:
        raise ValidationFailed(
            "Relationship is already archived" if archive else "Relationship is not archived",
            code="relationship_archived" if archive else "relationship_not_archived",
        )
    if not archive:
        rt = await load_rules(session, ws, type_id=row["relationship_type_id"])
        if rt.archived:
            raise _type_archived()
        candidate = _candidate(row)
        await lock_nodes(
            session, ws, [candidate.source_id, candidate.target_id, candidate.context_node_id]
        )
        await lock_relationship_anchors(session, ws, [(rt, candidate)])
        await check_relationship_rules(
            session, ws, rt, candidate, exclude=relationship_id, context_is_new=False
        )
    await session.execute(
        # Individual commands never carry a batch: restore clears it, archive sets none.
        text(
            "UPDATE relationship SET lifecycle = CAST(:lc AS claim_lifecycle), "
            "archived_at = CASE WHEN :archive THEN now() END, archive_batch_id = NULL, "
            "version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "lc": "archived" if archive else "active",
            "archive": archive,
            "uid": ctx.user_id,
            "ws": ws,
            "id": relationship_id,
        },
    )
    return CommandResult(
        value=await fetch_relationship(session, ws, relationship_id),
        target_ids=[relationship_id],
        field_keys=["lifecycle"],
    )


async def handle_archive_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: ArchiveRelationship
) -> CommandResult:
    return await _set_relationship_archived(
        session, ctx, cmd.relationship_id, cmd.expected_version, True
    )


async def handle_restore_relationship(
    session: AsyncSession, ctx: WorkspaceContext, cmd: RestoreRelationship
) -> CommandResult:
    return await _set_relationship_archived(
        session, ctx, cmd.relationship_id, cmd.expected_version, False
    )
