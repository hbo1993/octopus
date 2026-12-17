import { useCallback, useState } from "react"

/** The most records "Show whole graph" puts on the canvas (the API caps it at the same number). */
export const SHOW_ALL_LIMIT = 100

/**
 * Show the whole graph (up to SHOW_ALL_LIMIT records) instead of only the focus's neighbourhood.
 * A per-user, per-workspace view preference kept in this browser: it never changes graph data.
 */
export function useShowAll(workspaceId: string): [boolean, (on: boolean) => void] {
  const storageKey = `octopus.graph.showAll:${workspaceId}`
  const [on, setOn] = useState(() => read(storageKey))
  const update = useCallback(
    (next: boolean) => {
      setOn(next)
      try {
        if (next) window.localStorage.setItem(storageKey, "on")
        else window.localStorage.removeItem(storageKey)
      } catch {
        // Storage can be unavailable (private mode, quota); the setting still works for this visit.
      }
    },
    [storageKey],
  )
  return [on, update]
}

function read(storageKey: string): boolean {
  try {
    return window.localStorage.getItem(storageKey) === "on"
  } catch {
    return false
  }
}
