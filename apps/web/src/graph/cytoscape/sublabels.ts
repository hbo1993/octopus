import type { Core, NodeSingular } from "cytoscape"

import type { ZoomBand } from "./semanticZoom"
import { LABEL_MAX_WIDTH_PX, NODE_SUBLABEL_FONT_SIZE } from "./style"

/**
 * A node's secondary line (type, channel, date…) under its name. Cytoscape draws one label per node and cannot
 * style its lines differently, so the name stays the canvas label (13px semibold, theme fg) and this line is a
 * light HTML span (11px regular, muted) placed under the label's rendered box. Visual only: the canvas's
 * accessible descriptions are built from the view (describeNode), not from these spans.
 */

/** Whether Cytoscape currently draws the node's main label (so its secondary line may show too). */
export function mainLabelShown(node: NodeSingular, zoom: number): boolean {
  if (!node.visible()) return false
  if (!String(node.style("label") ?? "")) return false
  // hideLabel types and event hubs: text-opacity 0 unless hovered, selected or active.
  if (Number.parseFloat(String(node.style("text-opacity"))) === 0) return false
  // Level of detail: Cytoscape hides a label whose rendered size (font × zoom) is under min-zoomed-font-size.
  const min = Number.parseFloat(String(node.style("min-zoomed-font-size"))) || 0
  const size = Number.parseFloat(String(node.style("font-size"))) || 0
  return !(min > 0 && size * zoom < min)
}

function createSpan(layer: HTMLElement): HTMLSpanElement {
  const span = document.createElement("span")
  span.setAttribute("aria-hidden", "true")
  span.setAttribute("dir", "auto")
  Object.assign(span.style, {
    position: "absolute",
    pointerEvents: "none",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "clip",
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, sans-serif",
    fontWeight: "400",
    color: "var(--fg-muted)",
    // The canvas colour at the main label's backdrop opacity, so both lines read as one block.
    backgroundColor: "color-mix(in srgb, var(--canvas, var(--bg)) 85%, transparent)",
    transform: "translateX(-50%)",
  } satisfies Partial<CSSStyleDeclaration>)
  layer.appendChild(span)
  return span
}

/** Only touches the DOM when a value changed, so a pan or zoom over hundreds of nodes stays cheap. */
function set(span: HTMLSpanElement, key: "left" | "top" | "fontSize" | "lineHeight" | "padding" | "borderRadius" | "maxWidth" | "opacity", value: string) {
  if (span.style[key] !== value) span.style[key] = value
}

/**
 * Whether a node's secondary line shows in a semantic zoom band: never when far, everywhere when close, and in
 * between only on the hovered, selected or keyboard-active node (secondary lines need more zoom than names).
 */
export function sublabelInBand(node: NodeSingular, band: ZoomBand): boolean {
  if (band === "close") return true
  if (band === "far") return false
  return node.hasClass("hover") || node.hasClass("is-selected") || node.hasClass("is-active")
}

/**
 * Sync the secondary-line spans with the rendered graph: create, place, fade (ov-dim) or remove them.
 * `seen` collects the ids handled here (prefixed `sub:`), so the caller's shared cleanup keeps them.
 */
export function syncSublabels(cy: Core, layer: HTMLElement, spans: Map<string, HTMLSpanElement>, seen: Set<string>, band: ZoomBand = "close") {
  const zoom = cy.zoom()
  const px = (v: number) => `${Math.round(v * 10) / 10}px`
  cy.nodes("[sublabel]").forEach((node) => {
    if (!sublabelInBand(node, band) || !mainLabelShown(node, zoom)) return
    const id = `sub:${node.id()}`
    seen.add(id)
    let span = spans.get(id)
    if (!span) {
      span = createSpan(layer)
      spans.set(id, span)
    }
    const text = node.data("sublabel") as string
    if (span.textContent !== text) span.textContent = text
    const box = node.renderedBoundingBox({
      includeNodes: false, includeEdges: false, includeLabels: true, includeMainLabels: true,
      includeSourceLabels: false, includeTargetLabels: false, includeOverlays: false,
    } as Parameters<NodeSingular["renderedBoundingBox"]>[0])
    const fontSize = NODE_SUBLABEL_FONT_SIZE * zoom
    const pad = 3 * zoom
    // The label box includes the main label's backdrop padding: tuck under it so the two backdrops join.
    set(span, "left", px(node.renderedPosition().x))
    set(span, "top", px(box.y2 - pad))
    set(span, "fontSize", px(fontSize))
    set(span, "lineHeight", px(fontSize * 1.25))
    set(span, "padding", `0 ${px(pad)} ${px(pad * 0.67)}`)
    set(span, "borderRadius", px(pad))
    set(span, "maxWidth", px(LABEL_MAX_WIDTH_PX * zoom))
    set(span, "opacity", node.hasClass("ov-dim") ? "0.25" : "1")
  })
}
