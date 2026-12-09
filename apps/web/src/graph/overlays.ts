import type { GraphOverlays } from "./types"

/** Library-agnostic overlay resolution, shared by the Cytoscape and React Flow implementations. */
export interface OverlaySets {
  highlight: Set<string>
  path: Set<string>
  halo: Set<string>
  /** Dim everything that is neither highlighted nor on a path. */
  dim: boolean
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/**
 * Resolve overlay props to element id sets. Paths may list node and edge ids; consecutive node ids
 * also mark every edge between them (either direction), so callers can pass plain node sequences.
 */
export function overlaySets(overlays: GraphOverlays | undefined, edges: { id: string; source: string; target: string }[]): OverlaySets {
  const highlight = new Set(overlays?.highlight ?? [])
  const halo = new Set(overlays?.halos ?? [])
  const path = new Set<string>()
  const paths = overlays?.paths ?? []
  if (paths.length) {
    const byPair = new Map<string, string[]>()
    for (const e of edges) byPair.set(pairKey(e.source, e.target), [...(byPair.get(pairKey(e.source, e.target)) ?? []), e.id])
    for (const ids of paths) {
      ids.forEach((id, i) => {
        path.add(id)
        const next = ids[i + 1]
        if (next !== undefined) for (const edgeId of byPair.get(pairKey(id, next)) ?? []) path.add(edgeId)
      })
    }
  }
  return { highlight, path, halo, dim: Boolean(overlays?.dimOthers) && (highlight.size > 0 || path.size > 0) }
}
