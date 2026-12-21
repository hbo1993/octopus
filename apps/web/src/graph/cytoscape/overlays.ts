import type { Core } from "cytoscape"

import { overlaySets } from "../overlays"
import type { GraphOverlays } from "../types"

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
      ele.toggleClass("ov-ai", overlays?.aiContext === id)
    })
  })
}
