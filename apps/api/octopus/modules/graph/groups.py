"""Workspace group categories, their values (groups) and membership validation.

A category (e.g. "Company") applies to a list of node types and holds values: the ``node_group``
rows. A record holds at most one value per category (``node.groups`` stays a list of labels;
value names are unique per workspace). Records that already hold several values of one category
keep them while those values are unchanged; only new violations are refused. Power & interest is
the one built-in category: stored on ``node.power_interest`` and presented here read-only.
"""

from __future__ import annotations

from typing import Annotated, Any, ClassVar, Final, Literal, get_args
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from octopus.modules.commands.bus import Command, CommandResult, WorkspaceContext
from octopus.modules.graph.schemas import GroupLabel, PowerInterest
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed, VersionConflict
from octopus.platform.text import NoControl

Orientation = Literal["vertical", "horizontal"]
CategoryName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80), NoControl
]
POWER_INTEREST_CATEGORY: Final = "Power & interest"
DEFAULT_CATEGORY: Final = "Company"
POWER_INTEREST_NAMES: Final[dict[PowerInterest, str]] = {
    "manage_closely": "Manage closely",
    "keep_satisfied": "Keep satisfied",
    "keep_informed": "Keep informed",
    "monitor": "Monitor",
}
assert set(POWER_INTEREST_NAMES) == set(get_args(PowerInterest))
MAX_CATEGORY_TYPES: Final = 200


class GroupDefinitionIn(BaseModel):
    name: GroupLabel
    orientation: Orientation = "vertical"


class GroupCreateIn(GroupDefinitionIn):
    category_id: UUID = Field(description="The category this value belongs to.")


class GroupUpdateIn(GroupDefinitionIn):
    category_id: UUID | None = Field(
        default=None, description="Move the value to another category (administrators)."
    )


class GroupDefinitionOut(GroupDefinitionIn):
    id: UUID
    version: int
    category_id: UUID


class GroupValueOut(BaseModel):
    id: UUID | None = Field(description="The group's ID; null for built-in values.")
    key: PowerInterest | None = Field(
        description="The stored key of a built-in value (Power & interest); null otherwise."
    )
    name: str
    orientation: Orientation
    version: int


class GroupCategoryOut(BaseModel):
    id: UUID | None = Field(description="Null for the built-in Power & interest category.")
    built_in: Literal["power_interest", "company"] | None = Field(
        description="`company`: the built-in Company category (can't be renamed; always applies "
        "to the Person type). `power_interest`: the built-in Power & interest category."
    )
    name: str
    node_type_ids: list[UUID] = Field(description="The node types the category applies to.")
    version: int
    values: list[GroupValueOut]


class GroupCategoryIn(BaseModel):
    name: CategoryName
    node_type_ids: list[UUID] = Field(default_factory=list, max_length=MAX_CATEGORY_TYPES)


class GroupCategoryUpdateIn(BaseModel):
    name: CategoryName | None = None
    node_type_ids: list[UUID] | None = Field(default=None, max_length=MAX_CATEGORY_TYPES)

    @model_validator(mode="after")
    def _non_empty(self) -> GroupCategoryUpdateIn:
        for name in ("name", "node_type_ids"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null")
        if not self.model_fields_set & {"name", "node_type_ids"}:
            raise ValueError("At least one field is required")
        return self


class CreateGroup(Command):
    name: ClassVar[str] = "graph.create_group"
    definition: GroupDefinitionIn
    category_id: UUID


class UpdateGroup(Command):
    name: ClassVar[str] = "graph.update_group"
    group_id: UUID
    expected_version: int
    definition: GroupDefinitionIn
    category_id: UUID | None = None


class CreateGroupCategory(Command):
    name: ClassVar[str] = "graph.create_group_category"
    body: GroupCategoryIn


class UpdateGroupCategory(Command):
    name: ClassVar[str] = "graph.update_group_category"
    category_id: UUID
    expected_version: int
    body: GroupCategoryUpdateIn


_GROUP_COLS = "id, name, orientation, version, category_id"


def _ws(ctx: WorkspaceContext) -> UUID:
    if ctx.workspace_id is None:
        raise NotFound()
    return ctx.workspace_id


async def list_groups(ctx: WorkspaceContext) -> list[GroupDefinitionOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        return await fetch_groups(session, _ws(ctx))


async def fetch_groups(session: AsyncSession, ws: UUID) -> list[GroupDefinitionOut]:
    result = await session.execute(
        text(
            f"SELECT {_GROUP_COLS} FROM node_group "  # noqa: S608 - fixed columns
            "WHERE workspace_id = :ws ORDER BY lower(name), id"
        ),
        {"ws": ws},
    )
    return [GroupDefinitionOut.model_validate(dict(row)) for row in result.mappings()]


# --- Categories -------------------------------------------------------------------------------


async def list_group_categories(ctx: WorkspaceContext) -> list[GroupCategoryOut]:
    async with workspace_session(ctx.workspace_id, ctx.user_id) as session:
        return await fetch_group_categories(session, _ws(ctx))


async def fetch_group_categories(session: AsyncSession, ws: UUID) -> list[GroupCategoryOut]:
    rows = (
        (
            await session.execute(
                text(
                    "SELECT id, name, node_type_ids, version, built_in FROM group_category "
                    "WHERE workspace_id = :ws ORDER BY position, lower(name), id"
                ),
                {"ws": ws},
            )
        )
        .mappings()
        .all()
    )
    values: dict[UUID, list[GroupValueOut]] = {row["id"]: [] for row in rows}
    for group in await fetch_groups(session, ws):
        values.setdefault(group.category_id, []).append(
            GroupValueOut(
                id=group.id,
                key=None,
                name=group.name,
                orientation=group.orientation,
                version=group.version,
            )
        )
    out = [
        GroupCategoryOut(
            id=row["id"],
            built_in=row["built_in"],
            name=row["name"],
            node_type_ids=list(row["node_type_ids"]),
            version=row["version"],
            values=values[row["id"]],
        )
        for row in rows
    ]
    pi_types = (
        await session.execute(
            text(
                "SELECT id FROM node_type WHERE workspace_id = :ws AND has_power_interest "
                "ORDER BY created_at, id"
            ),
            {"ws": ws},
        )
    ).scalars()
    out.append(
        GroupCategoryOut(
            id=None,
            built_in="power_interest",
            name=POWER_INTEREST_CATEGORY,
            node_type_ids=list(pi_types),
            version=0,
            values=[
                GroupValueOut(id=None, key=key, name=name, orientation="vertical", version=0)
                for key, name in POWER_INTEREST_NAMES.items()
            ],
        )
    )
    return out


async def _category_row(session: AsyncSession, ws: UUID, category_id: UUID) -> dict[str, Any]:
    row = (
        (
            await session.execute(
                text(
                    "SELECT id, name, node_type_ids, version, built_in FROM group_category "
                    "WHERE workspace_id = :ws AND id = :id FOR UPDATE"
                ),
                {"ws": ws, "id": category_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise NotFound()
    return dict(row)


async def fetch_group_category(
    session: AsyncSession, ws: UUID, category_id: UUID
) -> GroupCategoryOut:
    found = next(
        (c for c in await fetch_group_categories(session, ws) if c.id == category_id), None
    )
    if found is None:
        raise NotFound()
    return found


async def _check_category_name(
    session: AsyncSession, ws: UUID, name: str, exclude: UUID | None = None
) -> None:
    if name.casefold() == POWER_INTEREST_CATEGORY.casefold():
        raise ValidationFailed(
            "Power & interest is built in. Choose another name.", code="reserved_category_name"
        )
    duplicate = (
        await session.execute(
            text(
                "SELECT 1 FROM group_category WHERE workspace_id = :ws "
                "AND lower(name) = lower(:name) AND (CAST(:ex AS uuid) IS NULL OR id <> :ex)"
            ),
            {"ws": ws, "name": name, "ex": exclude},
        )
    ).scalar_one_or_none()
    if duplicate is not None:
        raise ValidationFailed(
            "A category with that name already exists.", code="duplicate_category"
        )


async def _check_type_ids(session: AsyncSession, ws: UUID, ids: list[UUID]) -> list[UUID]:
    wanted = list(dict.fromkeys(ids))
    if not wanted:
        return []
    found = set(
        (
            await session.execute(
                text("SELECT id FROM node_type WHERE workspace_id = :ws AND id = ANY(:ids)"),
                {"ws": ws, "ids": wanted},
            )
        ).scalars()
    )
    if found != set(wanted):
        raise ValidationFailed(
            "Choose node types from this workspace.",
            code="unknown_node_type",
            errors=[
                {
                    "loc": ["body", "node_type_ids"],
                    "code": "unknown_node_type",
                    "msg": "Choose node types from this workspace.",
                }
            ],
        )
    return wanted


async def insert_category(
    session: AsyncSession,
    ws: UUID,
    name: str,
    node_type_ids: list[UUID],
    built_in: Literal["company"] | None = None,
) -> UUID:
    return UUID(
        str(
            (
                await session.execute(
                    text(
                        "INSERT INTO group_category (workspace_id, name, node_type_ids, position, "
                        "built_in) VALUES (:ws, :name, CAST(:types AS uuid[]), (SELECT coalesce("
                        "max(position) + 1, 0) FROM group_category WHERE workspace_id = :ws), "
                        ":built_in) RETURNING id"
                    ),
                    {"ws": ws, "name": name, "types": node_type_ids, "built_in": built_in},
                )
            ).scalar_one()
        )
    )


async def category_id_by_name(session: AsyncSession, ws: UUID, name: str) -> UUID | None:
    found = (
        await session.execute(
            text(
                "SELECT id FROM group_category WHERE workspace_id = :ws "
                "AND lower(name) = lower(:name)"
            ),
            {"ws": ws, "name": name},
        )
    ).scalar_one_or_none()
    return None if found is None else UUID(str(found))


async def default_category_id(session: AsyncSession, ws: UUID) -> UUID | None:
    """The "Company" category, if the workspace has it."""
    return await category_id_by_name(session, ws, DEFAULT_CATEGORY)


async def create_group_category(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateGroupCategory
) -> CommandResult:
    ws = _ws(ctx)
    await _check_category_name(session, ws, cmd.body.name)
    types = await _check_type_ids(session, ws, cmd.body.node_type_ids)
    category_id = await insert_category(session, ws, cmd.body.name, types)
    return CommandResult(
        value=await fetch_group_category(session, ws, category_id),
        target_ids=[category_id],
        field_keys=["name", "node_type_ids"],
    )


async def update_group_category(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateGroupCategory
) -> CommandResult:
    """Rename a category or change the types it applies to. Removing a type never touches the
    values records already hold: they simply can't be newly set on that type."""
    ws = _ws(ctx)
    row = await _category_row(session, ws, cmd.category_id)
    if row["version"] != cmd.expected_version:
        raise VersionConflict(current_version=row["version"])
    changed: list[str] = []
    name = str(row["name"])
    types: list[UUID] = list(row["node_type_ids"])
    if cmd.body.name is not None and cmd.body.name != name and row["built_in"] == "company":
        raise ValidationFailed(
            "Company is built in: it can't be renamed.",
            code="built_in_category",
            errors=[
                {
                    "loc": ["body", "name"],
                    "code": "built_in_category",
                    "msg": "Company is built in: it can't be renamed.",
                }
            ],
        )
    if cmd.body.name is not None and cmd.body.name != name:
        await _check_category_name(session, ws, cmd.body.name, exclude=cmd.category_id)
        name = cmd.body.name
        changed.append("name")
    if cmd.body.node_type_ids is not None:
        wanted = await _check_type_ids(session, ws, cmd.body.node_type_ids)
        if row["built_in"] == "company":
            # People always take a Company: the Person type stays in it.
            person = (
                (
                    await session.execute(
                        text(
                            "SELECT id FROM node_type WHERE workspace_id = :ws AND is_person "
                            "AND archived_at IS NULL"
                        ),
                        {"ws": ws},
                    )
                )
                .scalars()
                .all()
            )
            wanted += [p for p in person if p not in wanted]
        if wanted != types:
            types = wanted
            changed.append("node_type_ids")
    if changed:
        await session.execute(
            text(
                "UPDATE group_category SET name = :name, node_type_ids = CAST(:types AS uuid[]), "
                "version = version + 1 WHERE workspace_id = :ws AND id = :id"
            ),
            {"ws": ws, "id": cmd.category_id, "name": name, "types": types},
        )
    return CommandResult(
        value=await fetch_group_category(session, ws, cmd.category_id),
        target_ids=[cmd.category_id],
        field_keys=changed,
        audit=bool(changed),
    )


async def _check_category(session: AsyncSession, ws: UUID, category_id: UUID) -> None:
    found = (
        await session.execute(
            text("SELECT 1 FROM group_category WHERE workspace_id = :ws AND id = :id"),
            {"ws": ws, "id": category_id},
        )
    ).scalar_one_or_none()
    if found is None:
        raise ValidationFailed(
            "Choose a category from this workspace.",
            code="unknown_category",
            errors=[
                {
                    "loc": ["body", "category_id"],
                    "code": "unknown_category",
                    "msg": "Choose a category from this workspace.",
                }
            ],
        )


# --- Values (groups) --------------------------------------------------------------------------


async def insert_group(
    session: AsyncSession,
    ws: UUID,
    definition: GroupDefinitionIn,
    category_id: UUID,
) -> GroupDefinitionOut | None:
    result = await session.execute(
        text(
            "INSERT INTO node_group (workspace_id, name, orientation, category_id) "  # noqa: S608
            "VALUES (:ws, :name, :orientation, :category_id) "
            "ON CONFLICT (workspace_id, lower(name)) DO NOTHING "
            f"RETURNING {_GROUP_COLS}"
        ),
        {"ws": ws, "category_id": category_id, **definition.model_dump()},
    )
    row = result.mappings().one_or_none()
    return GroupDefinitionOut.model_validate(dict(row)) if row is not None else None


async def create_group(
    session: AsyncSession, ctx: WorkspaceContext, cmd: CreateGroup
) -> CommandResult:
    ws = _ws(ctx)
    await _check_category(session, ws, cmd.category_id)
    group = await insert_group(session, ws, cmd.definition, cmd.category_id)
    if group is None:
        raise ValidationFailed("A group with that name already exists.", code="duplicate_group")
    return CommandResult(
        value=group, target_ids=[group.id], field_keys=["name", "orientation", "category_id"]
    )


async def update_group(
    session: AsyncSession, ctx: WorkspaceContext, cmd: UpdateGroup
) -> CommandResult:
    ws = _ws(ctx)
    params = {"ws": ws, "id": cmd.group_id, **cmd.definition.model_dump()}
    result = await session.execute(
        text(
            f"SELECT {_GROUP_COLS} FROM node_group "  # noqa: S608 - fixed columns
            "WHERE workspace_id = :ws AND id = :id"
        ),
        params,
    )
    row = result.mappings().one_or_none()
    if row is None:
        raise NotFound()
    current = GroupDefinitionOut.model_validate(dict(row))
    if current.version != cmd.expected_version:
        raise VersionConflict(current_version=current.version)

    rename = current.name != cmd.definition.name
    orientation_changed = current.orientation != cmd.definition.orientation
    category_id = cmd.category_id or current.category_id
    moved = category_id != current.category_id
    if not rename and not orientation_changed and not moved:
        return CommandResult(value=current, target_ids=[current.id], audit=False)
    if moved:
        await _check_category(session, ws, category_id)

    # The workspace write lock serializes catalog changes and membership edits.
    if rename:
        duplicate = await session.execute(
            text(
                "SELECT 1 FROM node_group WHERE workspace_id = :ws "
                "AND id <> :id AND lower(name) = lower(:name)"
            ),
            params,
        )
        if duplicate.scalar_one_or_none() is not None:
            raise ValidationFailed("A group with that name already exists.", code="duplicate_group")
        await session.execute(
            text("""
                UPDATE node AS n SET
                    groups = ARRAY(
                        SELECT CASE WHEN lower(label) = lower(:old_name)
                               THEN CAST(:name AS text) ELSE label END
                        FROM unnest(n.groups) WITH ORDINALITY AS membership(label, position)
                        ORDER BY position
                    ),
                    version = n.version + 1,
                    updated_at = now(),
                    updated_by = :uid
                WHERE n.workspace_id = :ws AND EXISTS (
                    SELECT 1 FROM unnest(n.groups) AS membership(label)
                    WHERE lower(label) = lower(:old_name)
                )
            """),
            {"ws": ws, "old_name": current.name, "name": cmd.definition.name, "uid": ctx.user_id},
        )

    result = await session.execute(
        text(
            "UPDATE node_group SET name = :name, orientation = :orientation, "  # noqa: S608
            "category_id = :category_id, version = version + 1 "
            f"WHERE workspace_id = :ws AND id = :id RETURNING {_GROUP_COLS}"
        ),
        {**params, "category_id": category_id},
    )
    group = GroupDefinitionOut.model_validate(dict(result.mappings().one()))
    return CommandResult(
        value=group,
        target_ids=[group.id],
        field_keys=(["name", "groups"] if rename else [])
        + (["orientation"] if orientation_changed else [])
        + (["category_id"] if moved else []),
    )


# --- Membership validation --------------------------------------------------------------------


async def resolve_groups(session: AsyncSession, ws: UUID, labels: list[str]) -> list[str]:
    """The workspace's spelling of each label, in order; ``unknown_group`` if one is missing."""
    if not labels:
        return []
    result = await session.execute(
        text(
            "SELECT g.name FROM unnest(CAST(:labels AS text[])) "
            "WITH ORDINALITY AS input(label, idx) "
            "LEFT JOIN node_group g ON g.workspace_id = :ws AND lower(g.name) = lower(input.label) "
            "ORDER BY input.idx"
        ),
        {"ws": ws, "labels": labels},
    )
    names = list(result.scalars())
    if any(name is None for name in names):
        raise ValidationFailed("Choose groups from this workspace.", code="unknown_group")
    return list(dict.fromkeys(name for name in names if name is not None))


async def validate_groups(
    session: AsyncSession,
    ws: UUID,
    node_type_id: UUID,
    labels: list[str],
    previous: list[str] | None = None,
) -> list[str]:
    """Resolve ``labels`` for a record of ``node_type_id`` and apply the category rules.

    - a value newly given to the record must belong to a category that applies to its type
      (``group_not_for_type``); values it already holds stay even if the category no longer
      applies;
    - at most one value per category (``one_value_per_category``), except a category whose
      values on the record are unchanged from ``previous`` (records that already hold several
      keep them). ``previous`` is None on create, so the rule is strict there.
    """
    names = await resolve_groups(session, ws, labels)
    if not names:
        return names
    rows = (
        (
            await session.execute(
                text(
                    "SELECT lower(g.name) AS key, c.id AS category_id, c.name AS category, "
                    "CAST(:nt AS uuid) = ANY(c.node_type_ids) AS applies "
                    "FROM node_group g JOIN group_category c "
                    "ON c.workspace_id = g.workspace_id AND c.id = g.category_id "
                    "WHERE g.workspace_id = :ws AND lower(g.name) = ANY(:keys)"
                ),
                {
                    "ws": ws,
                    "nt": node_type_id,
                    "keys": list({n.lower() for n in [*names, *(previous or [])]}),
                },
            )
        )
        .mappings()
        .all()
    )
    info = {row["key"]: row for row in rows}
    before = {n.lower() for n in previous or []}
    by_category: dict[UUID, set[str]] = {}
    for name in names:
        row = info[name.lower()]
        if not row["applies"] and name.lower() not in before:
            label = (
                await session.execute(
                    text("SELECT label FROM node_type WHERE workspace_id = :ws AND id = :id"),
                    {"ws": ws, "id": node_type_id},
                )
            ).scalar_one()
            raise ValidationFailed(
                f"{row['category']} doesn't apply to {label}.",
                code="group_not_for_type",
                errors=[
                    {
                        "loc": ["body", "groups"],
                        "code": "group_not_for_type",
                        "msg": f"{row['category']} doesn't apply to {label}.",
                    }
                ],
            )
        by_category.setdefault(row["category_id"], set()).add(name.lower())
    for category_id, chosen in by_category.items():
        if len(chosen) < 2:
            continue
        held = {k for k in before if k in info and info[k]["category_id"] == category_id}
        if chosen != held:
            category = next(r["category"] for r in rows if r["category_id"] == category_id)
            raise ValidationFailed(
                f"Choose one {category} value.",
                code="one_value_per_category",
                errors=[
                    {
                        "loc": ["body", "groups"],
                        "code": "one_value_per_category",
                        "msg": f"Choose one {category} value.",
                    }
                ],
            )
    return names
