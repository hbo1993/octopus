import { Ban, ChevronDown } from "lucide-react"
import { useId, useRef, useState, type KeyboardEvent } from "react"

import { TypeIcon } from "@/components/TypeIcon"
import { iconLabel, isKnownIcon } from "@/lib/iconLabels"
import { Input } from "@/components/ui/input"
import { GRAPH_ICON_KEYS } from "@/graph/iconSet"
import { cn } from "@/lib/utils"

const COLUMNS = 4
const NO_ICON_LABEL = "No icon"

type Choice = string | null

/**
 * Searchable grid of the curated icon keys plus "No icon". The search box keeps focus and drives
 * the grid with `aria-activedescendant`: Arrow Down/Up move by row (Down from the box enters the
 * grid), Arrow Left/Right move within the grid, Enter chooses. Every icon shows its name.
 */
export function IconPicker({
  value,
  onChange,
  describedBy,
  invalid,
}: {
  value: string | null
  onChange: (value: string | null) => void
  describedBy?: string
  invalid?: boolean
}) {
  const uid = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(-1)
  const listId = `${uid}-icons`
  const searchId = `${uid}-search`
  const optionId = (choice: Choice) => `${uid}-icon-${choice ?? "none"}`

  const q = query.trim().toLowerCase()
  const choices: Choice[] = [
    ...(q === "" || NO_ICON_LABEL.toLowerCase().includes(q) ? [null] : []),
    ...GRAPH_ICON_KEYS.filter((k) => q === "" || k.includes(q) || iconLabel(k).toLowerCase().includes(q)),
  ]
  const current = isKnownIcon(value) ? value : null

  const toggle = () => {
    if (open) return setOpen(false)
    setQuery("")
    setActive(-1)
    setOpen(true)
  }

  const choose = (choice: Choice) => {
    onChange(choice)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const last = choices.length - 1
    const move = (next: number) => {
      event.preventDefault()
      if (last >= 0) setActive(Math.max(0, Math.min(last, next)))
    }
    switch (event.key) {
      case "ArrowDown":
        return move(active < 0 ? 0 : active + COLUMNS > last ? active : active + COLUMNS)
      case "ArrowUp":
        return move(active - COLUMNS < 0 ? active : active - COLUMNS)
      case "ArrowRight":
        if (active >= 0) move(active + 1)
        return
      case "ArrowLeft":
        if (active >= 0) move(active - 1)
        return
      case "Enter":
        event.preventDefault() // never submit the surrounding form from the search box
        if (active >= 0 && active <= last) choose(choices[active])
        return
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Icon: ${current ? iconLabel(current) : NO_ICON_LABEL}`}
        aria-expanded={open}
        aria-controls={open ? `${uid}-panel` : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        onClick={toggle}
        className={cn(
          "flex h-8 w-56 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none",
          "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive dark:bg-input/30",
        )}
      >
        {current ? <TypeIcon iconKey={current} /> : <Ban aria-hidden className="size-4 text-muted-foreground" />}
        <span className="flex-1 text-left">{current ? iconLabel(current) : NO_ICON_LABEL}</span>
        <ChevronDown aria-hidden className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>

      {open ? (
        <div id={`${uid}-panel`} className="flex flex-col gap-2 rounded-lg border bg-surface-1 p-2">
          <label htmlFor={searchId} className="sr-only">
            Search icons
          </label>
          <Input
            id={searchId}
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 && choices[active] !== undefined ? optionId(choices[active]) : undefined}
            placeholder="Search icons"
            autoComplete="off"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(-1)
            }}
            onKeyDown={onKeyDown}
          />
          {choices.length === 0 ? (
            <p role="status" className="px-1 py-2 text-sm text-muted-foreground">
              No icons match “{query.trim()}”.
            </p>
          ) : (
            <div id={listId} role="listbox" aria-label="Icons" className="grid grid-cols-4 gap-1">
              {choices.map((choice, i) => {
                const selected = choice === current
                return (
                  <div
                    key={choice ?? "none"}
                    id={optionId(choice)}
                    role="option"
                    aria-selected={selected}
                    onMouseDown={(e) => e.preventDefault()} // keep focus in the search box
                    onClick={() => choose(choice)}
                    className={cn(
                      "flex cursor-pointer flex-col items-center gap-1 rounded-md border border-transparent px-1 py-2 text-center text-xs",
                      "hover:bg-muted",
                      selected && "border-primary bg-primary/10",
                      i === active && "ring-2 ring-ring",
                    )}
                  >
                    {choice ? (
                      <TypeIcon iconKey={choice} className="size-5" />
                    ) : (
                      <Ban aria-hidden className="size-5 text-muted-foreground" />
                    )}
                    <span>{choice ? iconLabel(choice) : NO_ICON_LABEL}</span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
