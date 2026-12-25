import { Link } from "@tanstack/react-router"
import { Pencil, Plus } from "lucide-react"
import { useState, type FormEvent } from "react"

import { errorMessage } from "@/api/problem"
import type { NodeType } from "@/api/types"
import { ErrorState, PageSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Page, PageHeader } from "@/components/layout/Page"
import { useNodeTypes } from "@/features/ontology/api"
import { useWorkspace } from "@/features/workspaces/api"

import {
  useCreateGroup,
  useCreateGroupCategory,
  useGroupCategories,
  useUpdateGroup,
  useUpdateGroupCategory,
  type GroupCategory,
  type GroupValue,
} from "./api"

type Orientation = GroupValue["orientation"]

/**
 * Group categories (Company, Power & interest, …) with their values and the node types they apply to.
 * Everyone sees them (roles govern actions, never visibility); administrators change them.
 */
export function GroupsPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const admin = workspace.data?.role === "admin"
  const categories = useGroupCategories(workspaceId)
  const nodeTypes = useNodeTypes(workspaceId)
  const [creating, setCreating] = useState(false)

  if (workspace.isPending || categories.isPending) return <PageSkeleton />
  if (categories.isError) return <ErrorState error={categories.error} onRetry={() => void categories.refetch()} />

  const types = (nodeTypes.data ?? []).filter((type) => !type.archived_at && !type.is_event && !type.is_milestone)

  return (
    <Page width="narrow">
      <PageHeader title="Groups" count={categories.data.length}
        description={`Groups sort records into categories, such as Company or Power & interest. Each category applies to the node types you pick, and a record takes one value per category, shown as a tag. Groups don't replace relationships: who reports to whom is still a link.${admin ? "" : " Only administrators can change them."}`}
        actions={admin && !creating ? (
          <Button size="sm" onClick={() => setCreating(true)}><Plus aria-hidden /> New category</Button>
        ) : null} />
      {creating ? (
        <CategoryForm workspaceId={workspaceId} types={types} onDone={() => setCreating(false)} />
      ) : null}
      <ul aria-label="Group categories" className="flex flex-col gap-3">
        {categories.data.map((category) => (
          <CategoryCard key={category.id ?? "power_interest"} workspaceId={workspaceId} category={category}
            types={types} allTypes={nodeTypes.data ?? []} admin={admin} />
        ))}
      </ul>
    </Page>
  )
}

function CategoryForm({ workspaceId, types, category, onDone }: {
  workspaceId: string
  types: NodeType[]
  category?: GroupCategory & { id: string }
  onDone: () => void
}) {
  const create = useCreateGroupCategory(workspaceId)
  const update = useUpdateGroupCategory(workspaceId)
  const mutation = category ? update : create
  const [name, setName] = useState(category?.name ?? "")
  const [typeIds, setTypeIds] = useState<string[]>(category?.node_type_ids ?? [])
  // Company is built in: its name is fixed and the built-in Person type always takes it.
  const company = category?.built_in === "company"

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim() || mutation.isPending) return
    const body = { name: name.trim(), node_type_ids: typeIds }
    if (category) update.mutate({ category, body }, { onSuccess: onDone })
    else create.mutate(body, { onSuccess: onDone })
  }

  return (
    <form onSubmit={submit} aria-label={category ? `Edit ${category.name}` : "New category"}
      className="grid gap-3 rounded-xl border bg-card p-4">
      <label className="grid gap-1.5 text-sm font-medium">
        Category name
        <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus={!company}
          readOnly={company} aria-describedby={company ? "company-name-hint" : undefined} />
        {company ? <span id="company-name-hint" className="text-xs font-normal text-muted-foreground">Company is built in: its name can't be changed.</span> : null}
      </label>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1 text-sm font-medium">Applies to</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {types.map((type) => (
            <label key={type.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={typeIds.includes(type.id) || (company && type.is_person)}
                disabled={company && type.is_person}
                onChange={(event) => setTypeIds((previous) =>
                  event.target.checked ? [...previous, type.id] : previous.filter((id) => id !== type.id))} />
              {type.label}
            </label>
          ))}
        </div>
      </fieldset>
      {mutation.error ? <p role="alert" className="text-sm text-destructive">{errorMessage(mutation.error)}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={mutation.isPending || !name.trim()}>
          {category ? "Save changes" : "Create category"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={mutation.isPending} onClick={onDone}>Cancel</Button>
      </div>
    </form>
  )
}

function CategoryCard({ workspaceId, category, types, allTypes, admin }: {
  workspaceId: string
  category: GroupCategory
  types: NodeType[]
  allTypes: NodeType[]
  admin: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editingValue, setEditingValue] = useState<GroupValue & { id: string }>()
  const builtIn = category.built_in !== null
  const appliesTo = category.node_type_ids
    .map((id) => allTypes.find((type) => type.id === id)?.label)
    .filter((label): label is string => Boolean(label))
  const id = category.id

  if (editing && id) {
    return <li><CategoryForm workspaceId={workspaceId} types={types} category={{ ...category, id }} onDone={() => setEditing(false)} /></li>
  }

  return (
    <li aria-label={category.name} className="flex flex-col gap-2 rounded-xl border bg-card px-4 py-3">
      <div className="flex items-center gap-2">
        <span className="font-medium">{category.name}</span>
        {builtIn ? <Badge variant="outline">Built-in</Badge> : null}
        <span className="flex-1" />
        {admin && id ? (
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${category.name}`} title={category.built_in === "company" ? "Change types" : "Rename or change types"}
            onClick={() => setEditing(true)}><Pencil aria-hidden /></Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Applies to: {appliesTo.length ? appliesTo.join(", ") : "no types yet"}
        {category.built_in === "power_interest" ? <>
          {". "}Fixed values. Turn it on per type with the Power & interest group in{" "}
          <Link to="/w/$workspaceId/admin/node-types" params={{ workspaceId }} className="underline underline-offset-2">Node types</Link>.
        </> : null}
      </p>
      <ul aria-label={`${category.name} values`} className="flex flex-wrap items-center gap-1.5">
        {category.values.map((value) => (
          <li key={value.id ?? value.key ?? value.name}>
            {admin && value.id ? (
              <button type="button" aria-label={`Edit ${value.name}`} title="Rename"
                onClick={() => setEditingValue({ ...value, id: value.id as string })}
                className="rounded-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
                <Badge variant="secondary" className="font-normal">{value.name}</Badge>
              </button>
            ) : <Badge variant="secondary" className="font-normal">{value.name}</Badge>}
          </li>
        ))}
        {category.values.length === 0 ? <li className="text-xs text-muted-foreground">No values yet.</li> : null}
        {admin && id && !adding && !editingValue ? (
          <li>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(true)}><Plus aria-hidden /> Add value</Button>
          </li>
        ) : null}
      </ul>
      {adding && id ? <ValueForm workspaceId={workspaceId} categoryId={id} categoryName={category.name} onDone={() => setAdding(false)} /> : null}
      {editingValue && id ? (
        <ValueForm workspaceId={workspaceId} categoryId={id} categoryName={category.name} value={editingValue}
          onDone={() => setEditingValue(undefined)} />
      ) : null}
    </li>
  )
}

function ValueForm({ workspaceId, categoryId, categoryName, value, onDone }: {
  workspaceId: string
  categoryId: string
  categoryName: string
  value?: GroupValue & { id: string }
  onDone: () => void
}) {
  const create = useCreateGroup(workspaceId)
  const update = useUpdateGroup(workspaceId)
  const mutation = value ? update : create
  const [name, setName] = useState(value?.name ?? "")
  const [orientation, setOrientation] = useState<Orientation>(value?.orientation ?? "vertical")

  return (
    <form aria-label={value ? `Edit ${value.name}` : `New ${categoryName} value`}
      className="grid items-end gap-2 sm:grid-cols-[1fr_auto_auto]"
      onSubmit={(event) => {
        event.preventDefault()
        if (!name.trim() || mutation.isPending) return
        const body = { name: name.trim(), orientation, category_id: categoryId }
        if (value) update.mutate({ group: value, body }, { onSuccess: onDone })
        else create.mutate(body, { onSuccess: onDone })
      }}>
      <label className="grid gap-1 text-xs font-medium">
        Value name
        <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoFocus />
      </label>
      <div className="grid gap-1 text-xs font-medium">
        <span id={`orientation-${categoryId}`}>Column</span>
        <Select value={orientation} onValueChange={(next) => setOrientation(next === "horizontal" ? "horizontal" : "vertical")}>
          <SelectTrigger aria-labelledby={`orientation-${categoryId}`}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="vertical">Vertical column</SelectItem>
            <SelectItem value="horizontal">Horizontal row</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex gap-1">
        <Button type="submit" size="sm" disabled={mutation.isPending || !name.trim()}>{value ? "Save" : "Add"}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={mutation.isPending} onClick={onDone}>Cancel</Button>
      </div>
      {mutation.error ? <p role="alert" className="text-sm text-destructive sm:col-span-3">{errorMessage(mutation.error)}</p> : null}
    </form>
  )
}
