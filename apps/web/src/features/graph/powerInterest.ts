import { useCallback, useState } from "react"

import type { NeighbourhoodNode } from "./api"

export type PowerInterest = NonNullable<NeighbourhoodNode["power_interest"]>

/** Order: high power first, then high interest. Each value has its own badge glyph (bench/graphIcons.ts). */
export const POWER_INTEREST: readonly { key: PowerInterest; label: string; meaning: string }[] = [
  { key: "manage_closely", label: "Manage closely", meaning: "High power, high interest" },
  { key: "keep_satisfied", label: "Keep satisfied", meaning: "High power, lower interest" },
  { key: "keep_informed", label: "Keep informed", meaning: "Lower power, high interest" },
  { key: "monitor", label: "Monitor", meaning: "Lower power, lower interest" },
]

export const POWER_INTEREST_BY_KEY = new Map(POWER_INTEREST.map((entry) => [entry.key, entry]))

export function powerInterestLabel(key: PowerInterest): string {
  return POWER_INTEREST_BY_KEY.get(key)?.label ?? key
}

/** Same-origin badge image (public/graph-badges), drawn on the node's icon under `img-src 'self'`. */
export function powerInterestBadgeUrl(key: PowerInterest): string {
  return `${import.meta.env.BASE_URL}graph-badges/${key}.svg`
}

/**
 * Show or hide power / interest badges on the graph. A per-user, per-workspace view preference kept in
 * this browser only: it never calls the API and never changes graph data. Shown by default.
 */
export function usePowerInterestShown(workspaceId: string): [boolean, (shown: boolean) => void] {
  const storageKey = `octopus.graph.powerInterest:${workspaceId}`
  const [shown, setShown] = useState(() => readShown(storageKey))
  const update = useCallback(
    (next: boolean) => {
      setShown(next)
      try {
        if (next) window.localStorage.removeItem(storageKey)
        else window.localStorage.setItem(storageKey, "hidden")
      } catch {
        // Storage can be unavailable (private mode, quota); the toggle still works for this visit.
      }
    },
    [storageKey],
  )
  return [shown, update]
}

function readShown(storageKey: string): boolean {
  try {
    return window.localStorage.getItem(storageKey) !== "hidden"
  } catch {
    return true
  }
}

/** The toolbar's Edge labels: show every relationship's label. A view setting per workspace, off by default. */
export function useEdgeLabelsShown(workspaceId: string): [boolean, (shown: boolean) => void] {
  const storageKey = `octopus.graph.edgeLabels:${workspaceId}`
  const [shown, setShown] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === "shown"
    } catch {
      return false
    }
  })
  const update = useCallback(
    (next: boolean) => {
      setShown(next)
      try {
        if (next) window.localStorage.setItem(storageKey, "shown")
        else window.localStorage.removeItem(storageKey)
      } catch {
        // Storage can be unavailable; the toggle still works for this visit.
      }
    },
    [storageKey],
  )
  return [shown, update]
}

/** The toolbar's Merge events: events between the same records with the same channel show as one. On by default. */
export function useMergeEvents(workspaceId: string): [boolean, (on: boolean) => void] {
  const storageKey = `octopus.graph.mergeEvents:${workspaceId}`
  const [on, setOn] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) !== "off"
    } catch {
      return true
    }
  })
  const update = useCallback(
    (next: boolean) => {
      setOn(next)
      try {
        if (next) window.localStorage.removeItem(storageKey)
        else window.localStorage.setItem(storageKey, "off")
      } catch {
        // Storage can be unavailable; the toggle still works for this visit.
      }
    },
    [storageKey],
  )
  return [on, update]
}
