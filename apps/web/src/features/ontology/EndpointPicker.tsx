import { useId } from "react"

import type { EndpointType } from "@/api/types"

/** One selectable node type; `locked` rows are existing endpoints that edit mode cannot remove. */
export interface EndpointOption extends EndpointType {
  archived?: boolean
}

export interface EndpointSelection {
  any: boolean
  ids: string[]
}

/**
 * Multi-select of node types or "Any type". `lockedIds` (edit mode) can't be unchecked, and
 * `anyLocked` means the endpoint is already open to any type, so nothing can be narrowed.
 */
export function EndpointPicker({
  legend,
  options,
  value,
  onChange,
  lockedIds = [],
  anyLocked = false,
  error,
  id,
  status = "ready",
  onRetry,
}: {
  legend: string
  options: EndpointOption[]
  value: EndpointSelection
  onChange: (next: EndpointSelection) => void
  lockedIds?: string[]
  anyLocked?: boolean
  error?: string
  id?: string
  /** State of the node-type list backing the options. */
  status?: "ready" | "loading" | "error"
  onRetry?: () => void
}) {
  const errorId = useId()
  const toggle = (id: string, checked: boolean) =>
    onChange({ any: false, ids: checked ? [...value.ids, id] : value.ids.filter((x) => x !== id) })
  return (
    <fieldset id={id} tabIndex={-1} className="flex flex-col gap-1.5 outline-none" aria-describedby={error ? errorId : undefined}>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={value.any}
          disabled={anyLocked}
          onChange={(e) => onChange({ any: e.target.checked, ids: value.ids })}
        />
        Any type
      </label>
      {anyLocked ? (
        <p className="text-xs text-muted-foreground">Already open to any type. Endpoints can only be loosened.</p>
      ) : status === "loading" ? (
        <p role="status" className="text-xs text-muted-foreground">
          Loading node types…
        </p>
      ) : status === "error" ? (
        <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
          Couldn't load node types, so specific types can't be chosen.
          {onRetry ? (
            <button type="button" className="underline" onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </p>
      ) : (
        <ul className="grid gap-1 sm:grid-cols-2" aria-label={`${legend} node types`}>
          {options.map((o) => {
            const locked = lockedIds.includes(o.id)
            return (
              <li key={o.id}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={!value.any && value.ids.includes(o.id)}
                    disabled={locked || value.any}
                    onChange={(e) => toggle(o.id, e.target.checked)}
                  />
                  <span>{o.label}</span>
                  {o.archived ? <span className="text-xs text-fg-faint">(archived)</span> : null}
                  {locked ? <span className="text-xs text-fg-faint">locked</span> : null}
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

function side(types: string[] | null) {
  return types === null ? "Any type" : types.length === 0 ? "(choose types)" : types.join(" or ")
}

/** "**Person** leads **Project**" and "Project led by Person"; null endpoints read "Any type". */
export function RelationshipSentence({
  sourceNames,
  targetNames,
  forwardLabel,
  inverseLabel,
  symmetric,
}: {
  sourceNames: string[] | null
  targetNames: string[] | null
  forwardLabel: string
  inverseLabel: string
  symmetric: boolean
}) {
  const source = side(sourceNames)
  const target = side(targetNames)
  const forward = forwardLabel.trim() || "…"
  const inverse = inverseLabel.trim() || "…"
  return (
    <div className="flex flex-col gap-0.5 text-sm" data-testid="relationship-sentence">
      <p>
        <strong>{source}</strong> {forward} <strong>{target}</strong>
      </p>
      {symmetric ? null : (
        <p className="text-muted-foreground">
          {target} {inverse} {source}
        </p>
      )}
    </div>
  )
}
