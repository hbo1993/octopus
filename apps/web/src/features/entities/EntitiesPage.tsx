import { Network, Plus, Search } from "lucide-react"
import { useEffect, useState } from "react"

import { isApiError } from "@/api/problem"
import { EmptyState, ErrorState, NotFoundState, PermissionDeniedState, RedirectingState, TableSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { Claim } from "@/api/types"
import { CHOOSABLE_CLAIM_TYPES, CLAIM_TYPE_LABEL, DISTRIBUTION_LABEL, ORIGIN_LABEL, VERIFICATION_LABEL } from "@/features/claims/labels"
import { useNodeTypes } from "@/features/ontology/api"
import { useWorkspace } from "@/features/workspaces/api"

import { useNodes, type EntityFilters } from "./api"
import { CreateEntityDialog } from "./CreateEntityDialog"
import { EntityTable } from "./EntityTable"

const ALL_TYPES = "__all__"
const ANY = "__any__"

/** The claim filters (G09): one select per dimension, each "any" or one value. */
const CLAIM_FILTERS = [
  {
    key: "claimType",
    label: "Claim type",
    any: "Any claim type",
    // Assessment is never a claim type on these records (spec §5.3), so it is not offered.
    options: CHOOSABLE_CLAIM_TYPES.map((t) => [t.value, CLAIM_TYPE_LABEL[t.value]] as const),
  },
  { key: "verification", label: "Verification", any: "Any verification", options: Object.entries(VERIFICATION_LABEL) },
  { key: "origin", label: "Origin", any: "Any origin", options: Object.entries(ORIGIN_LABEL) },
  { key: "distribution", label: "Distribution", any: "Any distribution", options: Object.entries(DISTRIBUTION_LABEL) },
] as const

type ClaimFilterKey = (typeof CLAIM_FILTERS)[number]["key"]
type ClaimFilters = {
  claimType: Claim["claim_type"] | null
  verification: Claim["verification"] | null
  origin: Claim["origin"] | null
  distribution: Claim["distribution"] | null
}
const NO_CLAIM_FILTERS: ClaimFilters = { claimType: null, verification: null, origin: null, distribution: null }
const SEARCH_DEBOUNCE_MS = 250

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function EntitiesPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const types = useNodeTypes(workspaceId, { includeArchived: true })
  const [typeKey, setTypeKey] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [showArchived, setShowArchived] = useState(false)
  const [claimFilters, setClaimFilters] = useState<ClaimFilters>(NO_CLAIM_FILTERS)
  const [creating, setCreating] = useState(false)
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  // A selected type turns the list into that type's table: its property values come with the page.
  const filters: EntityFilters = { type: typeKey, q, includeArchived: showArchived, withProperties: typeKey !== null, ...claimFilters }
  const nodes = useNodes(workspaceId, filters)
  const canEdit = workspace.data?.role === "editor" || workspace.data?.role === "admin"

  if (isApiError(nodes.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(nodes.error, "not_found")) return <NotFoundState />
  if (isApiError(nodes.error, "forbidden_action"))
    return <PermissionDeniedState title="You can't view entities">Ask an administrator for access.</PermissionDeniedState>

  const items = nodes.data?.pages.flatMap((p) => p.items) ?? []
  const claimFiltered = Object.values(claimFilters).some((v) => v !== null)
  const filtered = typeKey !== null || q.trim() !== "" || showArchived || claimFiltered

  let body
  if (nodes.error && !nodes.data) body = <ErrorState error={nodes.error} onRetry={() => void nodes.refetch()} />
  else if (nodes.isPending) body = <TableSkeleton label="Loading entities" />
  else if (items.length === 0)
    body = (
      <EmptyState
        icon={Network}
        title={filtered ? "No matching entities" : "No entities yet"}
      >
        {filtered
          ? "Try a different type, search term or claim filter, or include archived entities."
          : canEdit
            ? "Create the first entity: an organisation, a person, a system or whatever your node types describe."
            : "Nothing has been added to this workspace yet. Editors can create entities."}
      </EmptyState>
    )
  else
    body = (
      <>
        <EntityTable workspaceId={workspaceId} typeKey={typeKey} rows={items} />
        {nodes.error ? <ErrorState error={nodes.error} onRetry={() => void nodes.fetchNextPage()} /> : null}
        {nodes.hasNextPage ? (
          <div className="flex justify-center">
            <Button variant="outline" size="sm" disabled={nodes.isFetchingNextPage} onClick={() => void nodes.fetchNextPage()}>
              {nodes.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </>
    )

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-8">
      <header className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Entities</h1>
          <p className="text-sm text-muted-foreground">The people, organisations and things tracked in this workspace.</p>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> New entity
          </Button>
        ) : null}
      </header>

      <div className="flex flex-wrap items-end gap-4" role="search" aria-label="Filter entities">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="entity-type-filter">Type</Label>
          <Select value={typeKey ?? ALL_TYPES} onValueChange={(v) => setTypeKey(v === ALL_TYPES ? null : v)}>
            <SelectTrigger id="entity-type-filter" className="w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_TYPES}>All types</SelectItem>
              {(types.data ?? [])
                .filter((t) => t.archived_at === null)
                .map((t) => (
                <SelectItem key={t.id} value={t.key}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-56 flex-1 flex-col gap-1.5">
          <Label htmlFor="entity-search">Search</Label>
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="entity-search"
              type="search"
              className="pl-8"
              placeholder="Search by name or alias"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        {CLAIM_FILTERS.map((f) => (
          <ClaimFilterSelect
            key={f.key}
            filterKey={f.key}
            label={f.label}
            any={f.any}
            options={f.options}
            value={claimFilters[f.key]}
            onChange={(v) => setClaimFilters((prev) => ({ ...prev, [f.key]: v }))}
          />
        ))}
        <label className="flex h-8 items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" className="size-4 accent-primary" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived
        </label>
      </div>

      {body}

      {canEdit ? <CreateEntityDialog workspaceId={workspaceId} open={creating} onOpenChange={setCreating} defaultTypeKey={typeKey} /> : null}
    </div>
  )
}

function ClaimFilterSelect({
  filterKey,
  label,
  any,
  options,
  value,
  onChange,
}: {
  filterKey: ClaimFilterKey
  label: string
  any: string
  options: readonly (readonly [string, string])[]
  value: string | null
  onChange: (value: string | null) => void
}) {
  const id = `entity-filter-${filterKey}`
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? ANY} onValueChange={(v) => onChange(v === ANY ? null : v)}>
        <SelectTrigger id={id} className="w-40">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>{any}</SelectItem>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
