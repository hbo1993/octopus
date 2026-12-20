import { Link } from "@tanstack/react-router"
import { TriangleAlert } from "lucide-react"

import { errorMessage } from "@/api/problem"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useWorkspace } from "@/features/workspaces/api"

import { categoriesFor, useGroupCategories, valuesIn, withCategoryValue, type GroupCategory } from "./api"

const NONE = "__none__"

/** The "Pick one <Category>" hint for a record that still holds several values in one category. */
export function PickOneWarning({ category }: { category: Pick<GroupCategory, "name"> }) {
  return (
    <span role="status" className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
      <TriangleAlert aria-hidden className="size-3.5" /> Pick one {category.name}
    </span>
  )
}

/** A single-choice select for one category; "None" clears it. */
export function CategoryValueSelect({ category, value, onChange, className }: {
  category: GroupCategory
  /** The record's whole groups array (labels). */
  value: readonly string[]
  onChange: (groups: string[]) => void
  className?: string
}) {
  const held = valuesIn(category, value)
  const current = held.length === 1
    ? category.values.find((item) => item.name.toLowerCase() === held[0].toLowerCase())?.name
    : undefined
  return (
    <Select value={held.length === 0 ? NONE : current ?? ""}
      onValueChange={(next) => onChange(withCategoryValue(category, value, next === NONE ? "" : next))}>
      <SelectTrigger aria-label={category.name} className={className ?? "min-w-40"}>
        <SelectValue placeholder={held.length > 1 ? held.join(", ") : "None"} />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectItem value={NONE}>None</SelectItem>
        {category.values.map((item) => <SelectItem key={item.id ?? item.name} value={item.name}>{item.name}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/**
 * One single-choice select per group category that applies to the record's type. Power & interest has
 * its own field (power_interest), so it isn't edited here. Values outside these categories are kept.
 */
export function GroupPicker({ workspaceId, nodeTypeId, value, onChange }: {
  workspaceId: string
  nodeTypeId: string | undefined
  value: string[]
  onChange: (groups: string[]) => void
}) {
  const categories = useGroupCategories(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const applicable = categoriesFor(categories.data, nodeTypeId).filter((category) => category.id !== null)
  const known = applicable.flatMap((category) => category.values.map((item) => item.name.toLowerCase()))
  const other = value.filter((name) => !known.includes(name.toLowerCase()))

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 text-sm font-medium">Groups</legend>
      {categories.isPending ? <p role="status" className="text-xs text-muted-foreground">Loading groups…</p> : null}
      {categories.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(categories.error)}</p> : null}
      {applicable.map((category) => (
        <div key={category.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="w-32 text-sm text-muted-foreground">{category.name}</span>
          <CategoryValueSelect category={category} value={value} onChange={onChange} />
          {valuesIn(category, value).length > 1 ? <PickOneWarning category={category} /> : null}
        </div>
      ))}
      {categories.data && applicable.length === 0 ? (
        <p className="text-sm text-muted-foreground">No group categories apply to this type.</p>
      ) : null}
      {other.length ? (
        <p className="text-xs text-muted-foreground">Also in: {other.join(", ")}</p>
      ) : null}
      {workspace.data?.role === "admin" ? (
        <Link to="/w/$workspaceId/admin/groups" params={{ workspaceId }} className="w-fit text-xs text-muted-foreground underline underline-offset-2">Manage groups</Link>
      ) : null}
    </fieldset>
  )
}
