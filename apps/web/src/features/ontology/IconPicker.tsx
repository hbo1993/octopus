import { Ban, ChevronDown } from "lucide-react"
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"

import { TypeIcon } from "@/components/TypeIcon"
import { iconLabel, isKnownIcon } from "@/lib/iconLabels"
import { Input } from "@/components/ui/input"
import { GRAPH_ICON_KEYS } from "@/graph/iconSet"
import { cn } from "@/lib/utils"

const NO_ICON_LABEL = "No icon"

type Choice = string | null

/**
 * Searchable list of the curated icon keys plus "No icon", laid out as a grid (combobox + listbox).
 * The search box keeps focus and drives the list with `aria-activedescendant`: Arrow Down/Up move
 * to the next/previous icon (Down from the box enters the list), Home/End jump to the first/last
 * once an icon is active, Arrow Left/Right also move while the search text is empty (never while
 * the caret is in typed text), Enter chooses, Escape closes the picker only. Every icon shows its name.
 */
export function IconPicker({
  id,
  value,
  onChange,
  describedBy,
  invalid,
}: {
  /** Id of the trigger button, so a visible label can point at it. */
  id?: string
  value: string | null
  onChange: (value: string | null) => void
  describedBy?: string
  invalid?: boolean
}) {
  const uid = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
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

  // Escape closes only the picker. Radix Dialog listens for Escape on the document in the capture
  // phase, so a React handler is too late: intercept on window (capture) first while open.
  useEffect(() => {
    if (!open) return
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return
      const target = event.target as Node | null
      if (!target || !(panelRef.current?.contains(target) || triggerRef.current?.contains(target))) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    window.addEventListener("keydown", onEscape, { capture: true })
    return () => window.removeEventListener("keydown", onEscape, { capture: true })
  }, [open])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const last = choices.length - 1
    const move = (next: number) => {
      event.preventDefault()
      if (last >= 0) setActive(Math.max(0, Math.min(last, next)))
    }
    switch (event.key) {
      case "ArrowDown":
        return move(active + 1)
      case "ArrowUp":
        return move(active - 1)
      case "Home":
        if (active >= 0) move(0)
        return
      case "End":
        if (active >= 0) move(last)
        return
      case "ArrowRight":
        if (query === "") move(active + 1)
        return
      case "ArrowLeft":
        if (query === "") move(active - 1)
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
        id={id}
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
        <div ref={panelRef} id={`${uid}-panel`} className="flex flex-col gap-2 rounded-lg border bg-surface-1 p-2">
          <label htmlFor={searchId} className="sr-only">
            Search icons
          </label>
          <Input
            id={searchId}
            role="combobox"
            aria-expanded
            aria-controls={choices.length > 0 ? listId : undefined}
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
