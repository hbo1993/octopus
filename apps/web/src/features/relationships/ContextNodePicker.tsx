import { useEffect, useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"

import { TypeChip } from "./TypeChip"

/** The chosen context node (enough to show it without another request). */
export interface ContextChoice {
  id: string
  display_name: string
  type: { id: string; label: string }
  archived?: boolean | null
}

const SEARCH_DEBOUNCE_MS = 250

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/**
 * Optional context node of a relationship (e.g. the project a reporting line applies to). Searches active entities of
 * the relationship type's context types only, one type at a time (a type select appears when there are several). The
 * server re-validates (`context_not_allowed`, `node_archived`).
 */
export function ContextNodePicker({
  workspaceId,
  contextTypeIds,
  value,
  onChange,
}: {
  workspaceId: string
  contextTypeIds: string[]
  value: ContextChoice | null
  onChange: (next: ContextChoice | null) => void
}) {
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const types = contextTypeIds.flatMap((id) => {
    const t = nodeTypes.data?.find((n) => n.id === id)
    return t ? [t] : []
  })
  const [typeId, setTypeId] = useState<string | null>(null)
  const current = types.find((t) => t.id === typeId) ?? types[0] ?? null
  const [search, setSearch] = useState("")
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const results = useNodes(
    workspaceId,
    { type: current?.key ?? null, q, includeArchived: false },
    { enabled: Boolean(current) && !value && q.trim().length > 0 },
  )
  const uid = useId()
  const legendId = `${uid}-legend`
  const hintId = `${uid}-hint`
  const items = results.data?.pages.flatMap((p) => p.items) ?? []
  const colorOf = (id: string) => nodeTypes.data?.find((t) => t.id === id)?.color ?? null

  return (
    <fieldset role="group" aria-labelledby={legendId} aria-describedby={hintId} className="flex flex-col gap-1.5">
      <legend id={legendId} className="mb-1 text-sm font-medium">
        Context (optional)
      </legend>
      <p id={hintId} className="text-xs text-muted-foreground">
        Where this holds, for example the project it applies to. {types.length > 0 ? `Allowed: ${types.map((t) => t.label).join(", ")}.` : ""}
      </p>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="flex min-w-0 items-center gap-2">
            <TypeChip label={value.type.label} color={colorOf(value.type.id)} />
            <span className="truncate font-medium">{value.display_name}</span>
            {value.archived ? <span className="text-muted-foreground">(archived)</span> : null}
          </span>
          <Button type="button" size="sm" variant="ghost" aria-label={`Clear context ${value.display_name}`} onClick={() => onChange(null)}>
            Clear
          </Button>
        </div>
      ) : nodeTypes.isPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          Loading…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {types.length > 1 ? (
              <select
                aria-label="Context type"
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={current?.id ?? ""}
                onChange={(e) => {
                  setTypeId(e.target.value)
                  setSearch("")
                }}
              >
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            ) : null}
            <Input
              type="search"
              aria-label={`Search ${current?.label ?? "context"} entities`}
              autoComplete="off"
              className="min-w-0 flex-1"
              placeholder={current ? `Search ${current.label} entities` : "Search"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {q.trim() ? (
            results.isError ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage(results.error)}
              </p>
            ) : results.isPending ? (
              <p role="status" className="text-xs text-muted-foreground">
                Searching…
              </p>
            ) : items.length === 0 ? (
              <p role="status" className="text-xs text-muted-foreground">
                No {current?.label ?? "matching"} entities match “{q.trim()}”.
              </p>
            ) : (
              <ul aria-label="Context search results" className="max-h-40 divide-y overflow-y-auto rounded-md border">
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => {
                        onChange({ id: n.id, display_name: n.display_name, type: { id: n.type.id, label: n.type.label } })
                        setSearch("")
                      }}
                    >
                      <TypeChip label={n.type.label} color={colorOf(n.type.id)} />
                      <span className="truncate font-medium">{n.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </>
      )}
    </fieldset>
  )
}
