import { Search } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { useEffect, useId, useMemo, useState } from "react"

import { errorMessage } from "@/api/problem"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { cn } from "@/lib/utils"

import { useSnapshot } from "./api"
import { EntityGlyph } from "./EntityGlyph"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const SEARCH_SHORTCUT = isMac ? "⌘K" : "Ctrl+K"

/**
 * Header search (Spotlight style): an icon button and ⌘K / Ctrl+K open a floating search over a dimmed page.
 * Same search as before (GET /nodes?q=…, 250 ms debounce); choosing a result calls `onPick` (focus the graph on it).
 */
export function SpotlightSearch({ workspaceId, onPick, triggerClassName, asOf }: {
  workspaceId: string
  /** Time travel: search the graph as it was at this moment (never records that only exist now). */
  asOf?: string
  onPick: (nodeId: string) => void
  /** The trigger is an icon button styled by its host (the graph toolbar). */
  triggerClassName?: string
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setOpen((value) => !value)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogPrimitive.Trigger asChild>
            <button type="button" aria-label="Search entities" aria-keyshortcuts={isMac ? "Meta+K" : "Control+K"} className={triggerClassName}>
              <Search className="size-4" aria-hidden />
            </button>
          </DialogPrimitive.Trigger>
        </TooltipTrigger>
        <TooltipContent>Search entities ({SEARCH_SHORTCUT})</TooltipContent>
      </Tooltip>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none" />
        <DialogPrimitive.Content aria-describedby={undefined}
          className="fixed top-[14vh] left-1/2 z-50 w-[min(600px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[14px] border bg-popover text-popover-foreground shadow-menu outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.98] motion-reduce:animate-none">
          <DialogPrimitive.Title className="sr-only">Search entities</DialogPrimitive.Title>
          {open ? <SearchBody asOf={asOf} workspaceId={workspaceId} onPick={(id) => { setOpen(false); onPick(id) }} /> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function SearchBody({ workspaceId, onPick, asOf }: { workspaceId: string; onPick: (nodeId: string) => void; asOf?: string }) {
  const [input, setInput] = useState("")
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const listId = useId()
  const search = input.trim()
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const settled = query === search
  const live = useNodes(workspaceId, { type: null, q: query, includeArchived: false }, { enabled: !asOf && search.length > 0 && settled })
  // Time travel searches the snapshot shown on the graph (names as they were then), by name, locally.
  const past = useSnapshot(workspaceId, asOf)
  const results = asOf ? { ...past, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: () => {} } : live
  const items = useMemo(() => {
    if (!settled) return []
    if (!asOf) return live.data?.pages.flatMap((page) => page.items) ?? []
    const needle = query.toLowerCase()
    return (past.data?.nodes ?? []).filter((node) => node.display_name.toLowerCase().includes(needle)).slice(0, 30)
  }, [settled, asOf, live.data, past.data, query])
  const types = useNodeTypes(workspaceId, { includeArchived: true })
  const typeById = useMemo(() => new Map((types.data ?? []).map((t) => [t.id, t])), [types.data])
  const current = Math.min(active, Math.max(items.length - 1, 0))
  const optionId = (index: number) => `${listId}-${index}`

  return (
    <div>
      <div className="flex items-center gap-2.5 border-b px-4">
        <Search className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
        <input autoFocus type="text" role="combobox" aria-label="Search entities" aria-expanded={items.length > 0}
          aria-controls={listId} aria-autocomplete="list" aria-activedescendant={items.length ? optionId(current) : undefined}
          autoComplete="off" spellCheck={false} placeholder="Search entities by name or alias"
          className="h-13 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-faint"
          value={input}
          onChange={(event) => { setInput(event.target.value); setActive(0) }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && items.length) {
              event.preventDefault()
              setActive((current + 1) % items.length)
            } else if (event.key === "ArrowUp" && items.length) {
              event.preventDefault()
              setActive((current - 1 + items.length) % items.length)
            } else if (event.key === "Enter" && items[current]) {
              event.preventDefault()
              onPick(items[current].id)
            }
          }} />
        <kbd className="rounded border px-1.5 font-sans text-[11px] leading-5 text-muted-foreground">Esc</kbd>
      </div>
      {search ? (
        <div className="max-h-[min(420px,60vh)] overflow-y-auto p-1.5">
          {!settled || results.isPending ? (
            <p role="status" className="px-3 py-2.5 text-[13px] text-muted-foreground">Searching…</p>
          ) : results.isError ? (
            <p role="alert" className="px-3 py-2.5 text-[13px] text-destructive">{errorMessage(results.error)}</p>
          ) : items.length === 0 ? (
            <p role="status" className="px-3 py-2.5 text-[13px] text-muted-foreground">No entities match “{search}”.</p>
          ) : (
            <ul id={listId} role="listbox" aria-label="Search results" className="grid gap-px">
              {items.map((item, index) => {
                const type = typeById.get(item.type.id)
                return (
                  <li key={item.id} id={optionId(index)} role="option" aria-selected={index === current}
                    className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2", index === current && "bg-muted")}
                    onMouseMove={() => index !== current && setActive(index)}
                    onClick={() => onPick(item.id)}>
                    <EntityGlyph color={type?.color} icon={type?.icon} appearance={type?.appearance} size={26} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{item.display_name}</span>
                      <span className="block truncate text-[12px] text-muted-foreground">{item.type.label}</span>
                    </span>
                    {index === current ? <kbd className="font-sans text-[11px] text-muted-foreground">↵</kbd> : null}
                  </li>
                )
              })}
            </ul>
          )}
          {results.hasNextPage && items.length ? (
            <button type="button" className="m-1 rounded-md px-2 py-1 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground"
              disabled={results.isFetchingNextPage} onClick={() => void results.fetchNextPage()}>
              {results.isFetchingNextPage ? "Loading…" : "More results"}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="px-4 py-3 text-[12px] text-muted-foreground">Type a name to find a record. ↑↓ to move, Enter to open on the graph.</p>
      )}
    </div>
  )
}
