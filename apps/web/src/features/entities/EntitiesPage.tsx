import { Link } from "@tanstack/react-router"
import { Network, Plus, Search } from "lucide-react"
import { useEffect, useMemo, useState } from "react"

import { isApiError } from "@/api/problem"
import { TypeIcon } from "@/components/TypeIcon"
import { EmptyState, ErrorState, NotFoundState, PermissionDeniedState, RedirectingState, TableSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useNodeTypes } from "@/features/ontology/api"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDate } from "@/lib/format"

import { useNodes, type EntityFilters } from "./api"
import { CreateEntityDialog } from "./CreateEntityDialog"

const ALL_TYPES = "__all__"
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
  const [creating, setCreating] = useState(false)
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const filters: EntityFilters = { type: typeKey, q, includeArchived: showArchived }
  const nodes = useNodes(workspaceId, filters)
  const canEdit = workspace.data?.role === "editor" || workspace.data?.role === "admin"
  const iconByType = useMemo(() => new Map((types.data ?? []).map((t) => [t.id, t.icon])), [types.data])

  if (isApiError(nodes.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(nodes.error, "not_found")) return <NotFoundState />
  if (isApiError(nodes.error, "forbidden_action"))
    return <PermissionDeniedState title="You can't view entities">Ask an administrator for access.</PermissionDeniedState>

  const items = nodes.data?.pages.flatMap((p) => p.items) ?? []
  const filtered = typeKey !== null || q.trim() !== "" || showArchived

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
          ? "Try a different type or search term, or include archived entities."
          : canEdit
            ? "Create the first entity: an organisation, a person, a system or whatever your node types describe."
            : "Nothing has been added to this workspace yet. Editors can create entities."}
      </EmptyState>
    )
  else
    body = (
      <>
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table aria-label="Entities">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((n) => (
                <TableRow key={n.id}>
                  <TableCell className="font-medium">
                    <Link
                      to="/w/$workspaceId/entities/$nodeId"
                      params={{ workspaceId, nodeId: n.id }}
                      className="hover:underline focus-visible:underline"
                    >
                      {n.display_name}
                    </Link>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <TypeIcon iconKey={iconByType.get(n.type.id)} className="size-3.5" />
                      {n.type.label}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex gap-1.5">
                      {/* Same wording as the entity page and graph inspector: Draft when the user chose
                          Save as draft, Incomplete when saved active but a required value is unknown. */}
                      {n.is_draft ? <Badge variant="outline">{n.saved_as_draft ? "Draft" : "Incomplete"}</Badge> : null}
                      {n.lifecycle === "archived" ? <Badge variant="outline">Archived</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell className="tabular text-right text-muted-foreground">{formatDate(n.updated_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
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
              placeholder="Search by name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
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
