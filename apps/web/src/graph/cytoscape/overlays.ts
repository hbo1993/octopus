import type { Core } from "cytoscape"

import type { GraphOverlays } from "../types"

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

/** Apply overlay classes in one batch. Purely visual: no element, data or position changes. */
export function applyOverlays(cy: Core, overlays: GraphOverlays | undefined) {
  const edges = cy.edges().map((e) => ({ id: e.id(), source: e.data("source") as string, target: e.data("target") as string }))
  const { highlight, path, halo, dim } = overlaySets(overlays, edges)
  cy.batch(() => {
    cy.elements().forEach((ele) => {
      const id = ele.id()
      if (ele.hasClass("eh-preview") || ele.hasClass("eh-ghost")) return
      ele.toggleClass("ov-highlight", highlight.has(id))
      ele.toggleClass("ov-path", path.has(id))
      ele.toggleClass("ov-halo", halo.has(id))
      ele.toggleClass("ov-dim", dim && !highlight.has(id) && !path.has(id))
    })
  })
}
