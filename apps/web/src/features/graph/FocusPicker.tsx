import { Search } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNodes } from "@/features/entities/api"

export function FocusPicker({ workspaceId, onPick }: { workspaceId: string; onPick: (nodeId: string) => void }) {
  const [input, setInput] = useState("")
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const queryId = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const search = input.trim()
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const showing = open && search.length > 0
  const settled = query === search
  const results = useNodes(workspaceId, { type: null, q: query, includeArchived: false }, { enabled: showing && settled })
  const items = settled ? results.data?.pages.flatMap((page) => page.items) ?? [] : []

  function choose(id: string) {
    searchInput.current?.focus()
    setInput("")
    setOpen(false)
    onPick(id)
  }

  return (
    <div
      role="search"
      aria-label="Graph entity search"
      className="relative w-full max-w-lg"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && showing) {
          event.stopPropagation()
          searchInput.current?.focus()
          setOpen(false)
        }
      }}
    >
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={searchInput}
        type="search"
        aria-label="Search entities"
        aria-controls={showing ? queryId : undefined}
        autoComplete="off"
        placeholder="Search entities by name or alias"
        className="h-9 bg-background pl-9"
        value={input}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setInput(event.target.value)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && showing && items.length === 1) {
            event.preventDefault()
            choose(items[0].id)
          } else if (event.key === "ArrowDown" && search) {
            event.preventDefault()
            if (showing) event.currentTarget.parentElement?.querySelector<HTMLButtonElement>("li button")?.focus()
            else setOpen(true)
          }
        }}
      />
      {showing ? (
        <div id={queryId} className="absolute inset-x-0 top-full z-30 mt-1.5 max-h-72 overflow-y-auto rounded-lg border bg-card shadow-md">
          {!settled || results.isPending ? (
            <p role="status" className="px-3 py-2 text-sm text-muted-foreground">Searching…</p>
          ) : results.isError ? (
            <p role="alert" className="px-3 py-2 text-sm text-destructive">{errorMessage(results.error)}</p>
          ) : items.length === 0 ? (
            <p role="status" className="px-3 py-2 text-sm text-muted-foreground">No entities match “{search}”.</p>
          ) : (
            <>
              <ul aria-label="Search results" className="divide-y">
                {items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => choose(item.id)}>
                      <span className="min-w-0 truncate font-medium">{item.display_name}</span>
                      <span className="text-right text-xs text-muted-foreground">{item.type.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {results.hasNextPage ? (
                <Button type="button" size="sm" variant="ghost" className="m-1" disabled={results.isFetchingNextPage}
                  onClick={() => void results.fetchNextPage()}>
                  {results.isFetchingNextPage ? "Loading…" : "More results"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
