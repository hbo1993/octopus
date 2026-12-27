/**
 * Layout positions for unsaved graph views. Session storage only, keyed by (workspace, focus);
 * never written into node data and never sent to the server (UI_DESIGN §4.3, ARCHITECTURE §1a).
 */

export interface StoredPosition {
  x: number
  y: number
  pinned?: boolean
}
export type Positions = Record<string, StoredPosition>

// v2: positions saved by the older ring and spiral layouts are dropped once, so the block layout shows.
const PREFIX = "octopus.graph.positions.v2:"

function storageKey(workspaceId: string, focusId: string) {
  return `${PREFIX}${workspaceId}:${focusId}`
}

function storage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function sanitize(raw: unknown): Positions {
  if (typeof raw !== "object" || raw === null) return {}
  const out: Positions = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue
    const { x, y, pinned } = value as Record<string, unknown>
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) continue
    out[id] = pinned === true ? { x, y, pinned: true } : { x, y }
  }
  return out
}

export function loadPositions(workspaceId: string, focusId: string): Positions {
  const raw = storage()?.getItem(storageKey(workspaceId, focusId))
  if (!raw) return {}
  try {
    return sanitize(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function savePositions(workspaceId: string, focusId: string, positions: Positions) {
  try {
    storage()?.setItem(storageKey(workspaceId, focusId), JSON.stringify(positions))
  } catch {
    /* quota or disabled storage: positions simply aren't kept */
  }
}

/** Positions belong to one workspace: drop every other workspace's entries on entry/switch. */
export function clearOtherWorkspacePositions(workspaceId: string) {
  const store = storage()
  if (!store) return
  const keep = `${PREFIX}${workspaceId}:`
  const stale: string[] = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key?.startsWith(PREFIX) && !key.startsWith(keep)) stale.push(key)
  }
  for (const key of stale) store.removeItem(key)
}

/** Every Octopus graph session entry (layout positions and recent focus ids). */
const GRAPH_SESSION_PREFIX = "octopus.graph."

/** Sign-out: drop all graph session entries so the next user of this tab starts clean. */
export function clearGraphSession() {
  const store = storage()
  if (!store) return
  const stale: string[] = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key?.startsWith(GRAPH_SESSION_PREFIX)) stale.push(key)
  }
  for (const key of stale) store.removeItem(key)
}
