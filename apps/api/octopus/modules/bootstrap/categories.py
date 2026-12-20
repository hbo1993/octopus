"""Group categories during an import: the types of imported records join the categories of
the group values they are given (an administrator's import only)."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text

from octopus.modules.changesets.schemas import AddNode, ChangeItem, EditNodeFields
from octopus.modules.commands.bus import WorkspaceContext, dispatch
from octopus.modules.graph.groups import (
    GroupCategoryUpdateIn,
    UpdateGroupCategory,
    fetch_group_categories,
    fetch_groups,
    update_group_category,
)
from octopus.platform.db import workspace_session


async def widen_categories(
    ctx: WorkspaceContext,
    role: str,
    items: list[ChangeItem],
    extra: list[tuple[str, str]] | None = None,
    *,
    unconfigured_only: bool = False,
) -> None:
    """An administrator's import adds each record's type to the category of a group value it
    gives the record, so no record is refused because the category doesn't apply to its type.
    ``extra`` holds further (group label, type key) pairs. Other importers' records that a
    category doesn't apply to are refused and become tasks.

    ``unconfigured_only`` (a staged batch, which can still be declined): only categories that
    apply to no type yet, such as one the reviewed schema step just made for a spreadsheet
    column, are widened, so a file can never change the types an existing category covers."""
    if role != "admin" or ctx.workspace_id is None:
        return
    ws = ctx.workspace_id
    by_node: dict[UUID, list[str]] = {}
    pairs: list[tuple[str, str | UUID]] = list(extra or [])
    for item in items:
        if isinstance(item, AddNode):
            pairs += [(g, item.node.node_type_key) for g in item.node.groups]
        elif isinstance(item, EditNodeFields) and item.groups:
            by_node[item.node.id] = item.groups
    if not pairs and not by_node:
        return
    async with workspace_session(ws, ctx.user_id) as session:
        groups = {g.name.casefold(): g.category_id for g in await fetch_groups(session, ws)}
        categories = {
            c.id: c for c in await fetch_group_categories(session, ws) if c.id is not None
        }
        type_ids = {
            str(r["key"]): r["id"]
            for r in (
                await session.execute(
                    text("SELECT key, id FROM node_type WHERE workspace_id = :ws"), {"ws": ws}
                )
            ).mappings()
        }
        if by_node:
            rows = await session.execute(
                text(
                    "SELECT id, node_type_id, groups FROM node "
                    "WHERE workspace_id = :ws AND id = ANY(:ids)"
                ),
                {"ws": ws, "ids": list(by_node)},
            )
            for r in rows.mappings():
                held = {g.casefold() for g in r["groups"]}
                pairs += [
                    (g, r["node_type_id"]) for g in by_node[r["id"]] if g.casefold() not in held
                ]
    wanted: dict[UUID, list[UUID]] = {}
    for label, type_ref in pairs:
        category_id = groups.get(label.casefold())
        type_id = type_ids.get(type_ref) if isinstance(type_ref, str) else type_ref
        if category_id is None or type_id is None or category_id not in categories:
            continue
        if unconfigured_only and categories[category_id].node_type_ids:
            continue
        current = wanted.setdefault(category_id, list(categories[category_id].node_type_ids))
        if type_id not in current:
            current.append(type_id)
    for category_id, types in wanted.items():
        category = categories[category_id]
        if types == category.node_type_ids:
            continue
        await dispatch(
            ctx,
            UpdateGroupCategory(
                category_id=category_id,
                expected_version=category.version,
                body=GroupCategoryUpdateIn(node_type_ids=types),
            ),
            update_group_category,
        )
