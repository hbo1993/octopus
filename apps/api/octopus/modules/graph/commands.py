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
* New rows are stamped with the definitions' distribution defaults (ADR-0002): a node with its
  type's default, a value with the most restrictive of its property's and its node type's
  default, a relationship with its type's default; every new row is also floored by
  ``ctx.derived_from`` (``graph.classification.floor_distribution``, plan M1.6 decision 8). A
  superseding value is never less restrictive than the row it replaces joined with that row's
  evidence (downgrades are a separate, explicit action).
* Record distribution (plan M1.3 decision 5, M1.6 decision 7): ``CreateNode.distribution`` and
  ``CreateRelationship.distribution`` default to the type's default and may not be below it
  (``distribution_below_default``) nor below ``derived_from`` (``distribution_below_source``).
  ``UpdateNode.distribution``
  may upgrade ``standard`` -> ``internal_only`` (audited as ``distribution``); the reverse is 403
  for every role and origin, before any write: it belongs to the manual-only administrator
  command ``governance.downgrade_distribution`` (DATA_MODEL section 12, deferred).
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
from typing import Any, ClassVar, Literal, cast
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.claims import check_claim_type, record_history
from octopus.modules.graph.classification import (
    check_no_downgrade,
    floor_distribution,
    max_distribution,
)
from octopus.modules.graph.evidence import evidence_counts, node_evidence
from octopus.modules.graph.groups import resolve_groups
from octopus.modules.graph.history import change_kind, validity_json
from octopus.modules.graph.queries import (
    context_uses,
    fetch_node,
    fetch_relationship,
    find_possible_duplicates,
    impact_fingerprint,
)
from octopus.modules.graph.rules import (
    Candidate,
    RelTypeRules,
    canonical,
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
    Distribution,
    Fingerprint,
    GroupLabels,
    ParticipantIn,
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
    display_name: DisplayName | None = None
    participants: list[ParticipantIn] = Field(
        default_factory=lambda: list[ParticipantIn](), max_length=MAX_PARTICIPANTS
    )
    properties: PropertyInputs = Field(default_factory=lambda: dict[str, PropertyInput]())
    mode: SaveMode = "active"
    aliases: Aliases = Field(default_factory=lambda: list[str]())
    distribution: Distribution | None = None  # None = the node type's default
    claim: ClaimIn | None = None  # None = fact / unverified
    property_validity: PropertyValidities = Field(default_factory=lambda: dict[str, Validity]())
    acknowledge_duplicates: bool = False


class UpdateNode(Command):
    """``None`` for a property clears it to unknown; ``display_name=None`` keeps the name."""

    name: ClassVar[str] = "graph.update_node"
    groups: GroupLabels | None = None
    node_id: UUID
    expected_version: int
    display_name: DisplayName | None = None
    properties: PropertyPatches = Field(default_factory=lambda: dict[str, PropertyInput | None]())
    mode: SaveMode = "active"
    aliases: Aliases | None = None  # None keeps the list; a list replaces it
    distribution: Distribution | None = None  # None keeps it; only an upgrade is accepted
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
    distribution: str  # max(property_def default, node_type default); internal_only > standard
    is_temporal: bool = False


async def _defs(session: AsyncSession, ws: UUID, node_type_id: UUID) -> dict[str, _Def]:
    rows = (
        await session.execute(
            text(
                "SELECT pd.key, pd.id, "
                "GREATEST(pd.distribution_default, nt.distribution_default)::text, pd.is_temporal "
                "FROM property_def pd JOIN node_type nt "
                "ON nt.workspace_id = pd.workspace_id AND nt.id = pd.node_type_id "
                "WHERE pd.workspace_id = :ws AND pd.node_type_id = :nt "
                "AND pd.deprecated_at IS NULL"
            ),
            {"ws": ws, "nt": node_type_id},
        )
    ).all()
    return {r[0]: _Def(r[1], r[2], r[3]) for r in rows}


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
    "value_state, value, lifecycle, version, distribution, created_by, updated_by, asserted_by, "
    f"claim_type, origin, {VALIDITY_COLUMNS_SQL}) "
    "VALUES (:ws, :id, :def, :node, :node_type, :state, CAST(:value AS jsonb), "
    "CAST(:lifecycle AS claim_lifecycle), :version, "
    "CAST(:dist AS distribution), :uid, :uid, :uid, "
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
    floor: str = "standard",
    validity: ValidityCols | None = None,
    claim_type: str = "fact",
) -> UUID:
    new_id = uuid4()
    # Every new value row: its definitions' default and the command's source (decision 8),
    # never below ``floor`` (the predecessor's record and evidence when superseding).
    distribution = max_distribution(
        (
            floor_distribution(
                None,
                type_default=cast(Distribution, definition.distribution),
                derived_from=ctx.derived_from,
                loc=["properties"],
            ),
            floor,
        )
    )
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
            "dist": distribution,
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


async def handle_create_node(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateNode
) -> CommandResult:
    ws = _ws(ctx)
    claim = _claim_in(cmd.claim)
    nt = (
        (
            await session.execute(
                text(
                    "SELECT id, archived_at, distribution_default::text AS distribution, "
                    "is_association FROM node_type WHERE workspace_id = :ws AND key = :k "
                    "FOR SHARE"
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
    compiled = await get_compiled(session, ws, nt["id"])
    parsed = compiled.validate_inputs(
        _raw(cmd.properties), mode="draft", member_ids=await _member_ids(session, ws, compiled)
    )
    _check_save_mode(compiled, cmd.mode, parsed)
    roles = await _resolve_participants(session, ws, nt["id"], cmd.participants)
    display_name, name_floor = await _display_name(session, ws, cmd, roles)
    distribution = floor_distribution(
        cmd.distribution,
        type_default=nt["distribution"],
        derived_from=ctx.derived_from,
        loc=["distribution"],
    )
    # No laundering (spec 4.3): a name derived from an Internal Only participant keeps that
    # classification. Raising it is never a downgrade, so an explicit "standard" is raised too.
    distribution = max_distribution((distribution, name_floor))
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
            "saved_as_draft, distribution, created_by, updated_by, asserted_by, claim_type, "
            "verification, origin, groups, starts_on) "
            "VALUES (:ws, :id, :nt, :name, :draft, :saved, CAST(:dist AS distribution), "
            ":uid, :uid, :uid, CAST(:claim_type AS claim_type), "
            "CAST(:verification AS claim_verification), CAST(:origin AS claim_origin), "
            "CAST(:groups AS text[]), :starts_on)"
        ),
        {
            "starts_on": cmd.starts_on,
            "groups": await resolve_groups(session, ws, cmd.groups),
            "ws": ws,
            "id": node_id,
            "nt": nt["id"],
            "name": display_name,
            "draft": cmd.mode == "draft" or not compiled.is_complete(parsed),
            "saved": cmd.mode == "draft",
            "dist": distribution,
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
    return CommandResult(
        value=await fetch_node(session, ws, node_id),
        target_ids=[node_id, *rel_ids],
        field_keys=[
            "display_name",
            *(["distribution"] if distribution != nt["distribution"] else []),
            *_claim_keys(claim),
            *(["aliases"] if cmd.aliases else []),
            *(["participants"] if cmd.participants else []),
            *sorted(parsed),
        ]
        + (["groups"] if cmd.groups else []),
    )


# --- Associations (plan M1.4 decision 10) ---------------------------------------------------


@dataclass(frozen=True)
class _Role:
    relationship_type_id: UUID
    display_slot: int | None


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
) -> tuple[str, str]:
    """(display name, classification floor). An omitted name is derived once from the end 1 and
    end 2 participants; it is ``internal_only`` when either participant is."""
    if cmd.display_name is not None:
        return cmd.display_name, "standard"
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
            text(
                "SELECT id, display_name, distribution::text FROM node "
                "WHERE workspace_id = :ws AND id = ANY(:ids)"
            ),
            {"ws": ws, "ids": [ends[0][0], ends[1][0]]},
        )
    ).all()
    by_id = {r[0]: (r[1], r[2]) for r in rows}
    (first, d1), (second, d2) = by_id[ends[0][0]], by_id[ends[1][0]]
    name = f"{first} \u2013 {second}"
    if len(name) > DISPLAY_NAME_MAX:
        raise _name_required("The participants' names are too long to combine; enter a name.")
    floor = "internal_only" if "internal_only" in (d1, d2) else "standard"
    return name, floor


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
                    "saved_as_draft, archive_batch_id, groups, distribution::text AS distribution "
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
                    "pv.distribution::text AS distribution, pv.claim_type::text AS claim_type, "
                    "(SELECT max(e.distribution)::text FROM evidence_link l JOIN evidence e "
                    "ON e.workspace_id = l.workspace_id AND e.id = l.evidence_id "
                    "WHERE l.workspace_id = pv.workspace_id AND l.property_value_id = pv.id) "
                    "AS evidence_distribution, "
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


_RETIRED_FLOOR = text(
    "SELECT pv.distribution::text AS record, "
    "(SELECT max(e.distribution)::text FROM evidence_link l JOIN evidence e "
    "ON e.workspace_id = l.workspace_id AND e.id = l.evidence_id "
    "WHERE l.workspace_id = pv.workspace_id AND l.property_value_id = pv.id) AS evidence "
    "FROM property_value pv WHERE pv.workspace_id = :ws AND pv.node_id = :n "
    "AND pv.property_def_id = :d AND pv.lifecycle <> 'active' "
    "ORDER BY pv.updated_at DESC, pv.created_at DESC, pv.id DESC LIMIT 1"
)


async def _retired_floor(
    session: AsyncSession, ws: UUID, node_id: UUID, property_def_id: UUID
) -> Distribution:
    """The most recent archived or superseded row's record joined with its evidence;
    ``standard`` when the property never had a value."""
    row = (
        (await session.execute(_RETIRED_FLOOR, {"ws": ws, "n": node_id, "d": property_def_id}))
        .mappings()
        .one_or_none()
    )
    return "standard" if row is None else max_distribution((row["record"], row["evidence"]))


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
        # Re-entering after a clear: floored by the latest retired row (record + evidence), so
        # clear-then-re-enter cannot launder Internal Only (fix round 1, decision 8).
        await _insert_value(
            session,
            ctx,
            node_id,
            node_type_id,
            definition,
            wanted,
            validity=new_cols,
            floor=await _retired_floor(session, _ws(ctx), node_id, definition.id),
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
        # Decision 8: at least the predecessor's record joined with its evidence, so
        # re-entering the same value can never shed Internal Only evidence (Review Focus 1).
        floor=max_distribution((current["distribution"], current["evidence_distribution"])),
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
    check_no_downgrade(node["distribution"], cmd.distribution)
    distribution: str = cmd.distribution or node["distribution"]
    reclassified = distribution != node["distribution"]
    compiled: CompiledType = await get_compiled(session, ws, node["node_type_id"])
    active = await _active_values(session, ws, cmd.node_id)
    parsed = compiled.validate_inputs(
        _raw(cmd.properties),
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
    groups = node["groups"] if cmd.groups is None else await resolve_groups(session, ws, cmd.groups)
    groups_changed = groups != node["groups"]
    if not (
        changed
        or renamed
        or redrafted
        or intent
        or aliases_changed
        or reclassified
        or groups_changed
    ):
        return CommandResult(
            value=await fetch_node(session, ws, cmd.node_id), target_ids=[cmd.node_id], audit=False
        )
    await session.execute(
        text(
            "UPDATE node SET display_name = :name, is_draft = :draft, saved_as_draft = :saved, "
            "groups = CAST(:groups AS text[]), distribution = CAST(:dist AS distribution), "
            "version = version + 1, "
            "updated_at = now(), updated_by = :uid WHERE workspace_id = :ws AND id = :id"
        ),
        {
            "name": new_name,
            "groups": groups,
            "draft": draft,
            "saved": saved,
            "dist": distribution,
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
    return CommandResult(
        value=await fetch_node(session, ws, cmd.node_id),
        target_ids=[cmd.node_id],
        field_keys=(["display_name"] if renamed else [])
        + (["distribution"] if reclassified else [])
        + (["aliases"] if aliases_changed else [])
        + (["groups"] if groups_changed else [])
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
    current = impact_fingerprint(
        cmd.node_id, node["version"], [(r["id"], r["version"]) for r in rels], link_ids
    )
    if not hmac.compare_digest(current, cmd.confirm_fingerprint):
        raise ConfirmationRequired("The entity changed since the preview", code="preview_stale")
    deleted: list[UUID] = (
        await session.execute(text("SELECT octopus_delete_node(:n)"), {"n": cmd.node_id})
    ).scalar_one()
    if sorted(deleted, key=str) != sorted((r["id"] for r in rels), key=str):
        raise RuntimeError("delete removed a different relationship set than was locked")
    return CommandResult(
        value=DeletedNodeOut(id=cmd.node_id, deleted_relationship_ids=deleted),
        target_ids=[cmd.node_id, *deleted],
        field_keys=[],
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
    distribution: Distribution | None = None  # None = the type's default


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
    distribution: Distribution | None = None,
) -> UUID:
    """Insert a checked candidate. ``distribution=None`` = its type's default (ADR-0002); every
    row is floored by the command's source (``floor_distribution``)."""
    ws = _ws(ctx)
    rel_id = uuid4()
    stamped = floor_distribution(
        distribution,
        type_default=rt.distribution_default,
        derived_from=ctx.derived_from,
        loc=["distribution"],
    )
    await session.execute(
        text(
            "INSERT INTO relationship (workspace_id, id, relationship_type_id, source_id, "  # noqa: S608
            "target_id, context_node_id, distribution, created_by, updated_by, asserted_by, "
            f"claim_type, verification, origin, {VALIDITY_COLUMNS_SQL}) "
            "VALUES (:ws, :id, :rt, :s, :t, :ctx, CAST(:dist AS distribution), :uid, :uid, :uid, "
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
            "dist": stamped,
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
    candidate = Candidate(source, target, cmd.context_node_id, to_columns(cmd.validity))
    await lock_relationship_anchors(session, ws, [(rt, candidate)])
    await check_relationship_rules(session, ws, rt, candidate)
    rel_id = await _insert_relationship(session, ctx, rt, candidate, claim, cmd.distribution)
    return CommandResult(
        value=await fetch_relationship(session, ws, rel_id),
        target_ids=[rel_id],
        field_keys=(["validity"] if cmd.validity is not None else [])
        + (["distribution"] if cmd.distribution not in (None, rt.distribution_default) else [])
        + (["context_node_id"] if cmd.context_node_id is not None else [])
        + _claim_keys(claim),
    )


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
