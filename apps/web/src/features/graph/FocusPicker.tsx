import { Link } from "@tanstack/react-router"
import { Network } from "lucide-react"
import { useEffect, useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import type { NodeSummary } from "@/api/types"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { TypeChip } from "@/features/relationships/TypeChip"

import { recentFocus, useRecentFocusNodes } from "./api"

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

type PickItem = Pick<NodeSummary, "id" | "display_name"> & { type: { id: string; label: string } }

/** "Start from…": the graph never opens on the whole workspace (UI_DESIGN §3b). */
export function FocusPicker({ workspaceId, onPick }: { workspaceId: string; onPick: (nodeId: string) => void }) {
  const [search, setSearch] = useState("")
  const q = useDebounced(search, 250)
  const searchId = useId()
  const results = useNodes(workspaceId, { type: null, q, includeArchived: false }, { enabled: q.trim().length > 0 })
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const [recentIds] = useState(() => recentFocus.get(workspaceId))
  const recent = useRecentFocusNodes(workspaceId, recentIds)
  const recentNodes = recent.flatMap((r) => (r.data && r.data.lifecycle !== "archived" ? [r.data] : []))
  const colorOf = (typeId: string) => nodeTypes.data?.find((t) => t.id === typeId)?.color ?? null
  const items = results.data?.pages.flatMap((p) => p.items) ?? []

  const list = (label: string, nodes: PickItem[]) => (
    <ul aria-label={label} className="divide-y rounded-xl border bg-card">
      {nodes.map((n) => (
        <li key={n.id}>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            onClick={() => onPick(n.id)}
          >
            <TypeChip label={n.type.label} color={colorOf(n.type.id)} />
            <span className="truncate font-medium">{n.display_name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{n.type.label}</span>
          </button>
        </li>
      ))}
    </ul>
  )

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-6 py-10">
      <header className="flex flex-col gap-1">
        <span className="eyebrow text-fg-faint">Graph</span>
        <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight">
          <Network aria-hidden className="size-6" /> Start from an entity
        </h1>
        <p className="text-sm text-muted-foreground">The graph opens focused on one entity and its direct relationships. Expand from there.</p>
      </header>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={searchId}>Start from…</Label>
        <Input
          id={searchId}
          type="search"
          autoComplete="off"
          autoFocus
          placeholder="Search entities by name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {q.trim() ? (
        results.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(results.error)}
          </p>
        ) : results.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Searching…
          </p>
        ) : items.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            No entities match “{q.trim()}”.
          </p>
        ) : (
          list("Search results", items)
        )
      ) : recentNodes.length > 0 ? (
        <section aria-labelledby="graph-recent" className="flex flex-col gap-2">
          <h2 id="graph-recent" className="text-sm font-medium text-muted-foreground">
            Recent in this session
          </h2>
          {list("Recent", recentNodes)}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">
          Search above, or open an entity from{" "}
          <Link to="/w/$workspaceId/entities" params={{ workspaceId }} className="text-ink-text underline-offset-2 hover:underline">
            Entities
          </Link>{" "}
          and choose “Open in graph”.
        </p>
      )}
    </div>
  )
}
