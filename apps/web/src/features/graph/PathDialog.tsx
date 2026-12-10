import { useEffect, useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { TypeChip } from "@/features/relationships/TypeChip"

/** Same debounce as ConnectDialog's entity search. */
const SEARCH_DEBOUNCE_MS = 250

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/** Path view with one entity chosen: asks for the other end (plan M1.5 decision 7). A read only. */
export function PathDialog({
  workspaceId,
  from,
  onPick,
  onClose,
}: {
  workspaceId: string
  from: { id: string; display_name: string }
  onPick: (toId: string) => void
  onClose: () => void
}) {
  const [search, setSearch] = useState("")
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const results = useNodes(workspaceId, { type: null, q, includeArchived: false }, { enabled: q.trim().length > 0 })
  const nodeTypes = useNodeTypes(workspaceId)
  const colorOf = (typeId: string) => nodeTypes.data?.find((t) => t.id === typeId)?.color ?? null
  const searchId = useId()
  const items = (results.data?.pages.flatMap((p) => p.items) ?? []).filter((n) => n.id !== from.id)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Find a connection from {from.display_name} to…</DialogTitle>
          <DialogDescription>Shows up to 3 of the shortest connections of at most 4 steps, over current relationships.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={searchId}>Other entity</Label>
          <Input
            id={searchId}
            type="search"
            autoComplete="off"
            placeholder="Search entities by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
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
                No entities match “{q.trim()}”.
              </p>
            ) : (
              <ul aria-label="Search results" className="max-h-48 divide-y overflow-y-auto rounded-md border">
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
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
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
