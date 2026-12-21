import { useCallback, useState } from "react"

/** The node counts "Whole graph" can show; the API caps it at the largest. */
export const SHOW_ALL_LIMITS = [50, 100, 200, 300] as const
export type ShowAllLimit = (typeof SHOW_ALL_LIMITS)[number]
const DEFAULT_LIMIT: ShowAllLimit = 100

/**
 * Show the whole graph (up to a chosen number of records) instead of only the focus's
 * neighbourhood. A per-user, per-workspace view preference kept in this browser: it never
 * changes graph data. On by default until the user turns it off; the stored choice wins.
 * Returns the limit when on, or null when off.
 */
export function useShowAll(
  workspaceId: string,
): [ShowAllLimit | null, (on: boolean) => void, (limit: ShowAllLimit) => void] {
  const storageKey = `octopus.graph.showAll:${workspaceId}`
  const [state, setState] = useState(() => read(storageKey))
  const save = useCallback(
    (next: { on: boolean; limit: ShowAllLimit }) => {
      setState(next)
      try {
        if (next.on) window.localStorage.setItem(storageKey, String(next.limit))
        else window.localStorage.setItem(storageKey, `off:${next.limit}`)
      } catch {
        // Storage can be unavailable (private mode, quota); the setting still works for this visit.
      }
    },
    [storageKey],
  )
  const setOn = useCallback((on: boolean) => save({ ...state, on }), [save, state])
  const setLimit = useCallback((limit: ShowAllLimit) => save({ on: true, limit }), [save])
  return [state.on ? state.limit : null, setOn, setLimit]
}

function read(storageKey: string): { on: boolean; limit: ShowAllLimit } {
  try {
    const stored = window.localStorage.getItem(storageKey)
    // No choice yet: the whole graph is on by default (product owner, 2026-12-21).
    if (stored === null) return { on: true, limit: DEFAULT_LIMIT }
    const off = stored.startsWith("off:")
    const value = off ? stored.slice(4) : stored
    // "on" was the setting's earlier form, before the limit could be chosen.
    const limit = SHOW_ALL_LIMITS.find((l) => String(l) === value) ?? DEFAULT_LIMIT
    return { on: !off, limit }
  } catch {
    return { on: true, limit: DEFAULT_LIMIT }
  }
}
