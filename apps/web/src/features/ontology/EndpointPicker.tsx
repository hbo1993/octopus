import { useId } from "react"

import type { EndpointType, NodeType } from "@/api/types"

/** One selectable node type; `locked` rows are existing endpoints that edit mode cannot remove. */
export interface EndpointOption extends EndpointType {
  archived?: boolean
  /** The full node type, when the option comes from the active list (used by `filter`). */
  nodeType?: NodeType
}

export interface EndpointSelection {
  any: boolean
  ids: string[]
}

/**
 * Multi-select of node types or "Any type". `lockedIds` (edit mode) can't be unchecked, and
 * `anyLocked` means the endpoint is already open to any type, so nothing can be narrowed.
 * `filter` hides node types it rejects (locked rows always stay); `allowAny={false}` drops the
 * "Any type" choice (context types are always a list) and `emptyText` explains an empty list.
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
  filter,
  allowAny = true,
  emptyText,
  note,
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
  filter?: (t: NodeType) => boolean
  allowAny?: boolean
  emptyText?: string
  /** Extra explanation shown under the list and announced with the group (e.g. why rows are locked). */
  note?: string
}) {
  const errorId = useId()
  const noteId = useId()
  const shown = filter
    ? options.filter((o) => lockedIds.includes(o.id) || (o.nodeType !== undefined && filter(o.nodeType)))
    : options
  // Ticking a type while "Any type" is on narrows the end to that type (plus locked ones):
  // the rows stay clickable rather than greyed out behind the "Any type" box.
  const toggle = (id: string, checked: boolean) => {
    const base = value.any ? lockedIds : value.ids
    onChange({ any: false, ids: checked ? [...base.filter((x) => x !== id), id] : base.filter((x) => x !== id) })
  }
  return (
    <fieldset id={id} tabIndex={-1} className="flex flex-col gap-1.5 outline-none" aria-describedby={[note ? noteId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined}>
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {allowAny ? (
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
      ) : null}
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
      ) : shown.length === 0 && emptyText ? (
        <p className="text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="grid gap-1 sm:grid-cols-2" aria-label={`${legend} node types`}>
          {shown.map((o) => {
            const locked = lockedIds.includes(o.id)
            return (
              <li key={o.id}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={!value.any && value.ids.includes(o.id)}
                    disabled={locked}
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
      {note ? (
        <p id={noteId} className="text-xs text-muted-foreground">
          {note}
        </p>
      ) : null}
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
