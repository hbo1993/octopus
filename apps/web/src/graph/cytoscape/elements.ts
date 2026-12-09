import { graphIconFile, iconInkFor, iconKeyOrFallback } from "../iconSet"
import type { CanvasClaimMark, CanvasEdge, CanvasNode } from "../types"

/** UI_DESIGN §3b: "up to two badge glyphs". */
export const MAX_BADGES = 2
/** Midpoint glyph of a collapsed association edge (UI_DESIGN §3b). */
export const ASSOCIATION_GLYPH = "⬡"

/** Compact ClaimMarks text (UI_DESIGN §1.3); the outline part lives in the stylesheet. */
const CLAIM_TEXT: Record<CanvasClaimMark, string> = {
  pending: "Pending ·",
  disputed: "⚠",
  internal: "⊘",
}

/**
 * Cytoscape draws one label per node, so badge glyphs and the claim mark lead the name: they stay
 * visible when a long name is ellipsised. Nodes without marks keep their plain label.
 */
export function nodeLabel(n: CanvasNode): string {
  const marks = [...(n.badges ?? []).slice(0, MAX_BADGES), ...(n.claim ? [CLAIM_TEXT[n.claim]] : [])]
  return marks.length ? `${marks.join(" ")} ${n.label}` : n.label
}

/**
 * Same-origin icon file for a node (public/graph-icons, generated from the bundled icon set), so the
 * canvas draws it as a background image under `img-src 'self'` without `data:` URIs (UI_DESIGN §4.9).
 */
export function iconUrl(key: string, color: string | null): string {
  return `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(key), iconInkFor(color))}`
}

/** Optional display fields only appear when set, so production nodes keep exactly their CP3 data. */
export function nodeData(n: CanvasNode): Record<string, unknown> {
  return {
    id: n.id,
    label: nodeLabel(n),
    typeKey: n.typeKey,
    draft: n.isDraft,
    ...(n.color ? { color: n.color } : {}),
    ...(n.shape ? { shape: n.shape } : {}),
    ...(n.claim ? { claim: n.claim } : {}),
    ...(n.iconKey ? { icon: n.iconKey, iconUrl: iconUrl(n.iconKey, n.color) } : {}),
  }
}

export function edgeData(e: CanvasEdge): Record<string, unknown> {
  return { id: e.id, source: e.source, target: e.target, label: e.label, symmetric: e.symmetric }
}

/**
 * A collapsed association node becomes an undirected edge between its participants. The edge id IS
 * the association node's id, so tapping the glyph selects (inspects) the association node.
 */
export function associationEdgeData(n: CanvasNode & { association: NonNullable<CanvasNode["association"]> }): Record<string, unknown> {
  return {
    id: n.id,
    source: n.association.sourceId,
    target: n.association.targetId,
    label: `${ASSOCIATION_GLYPH} ${nodeLabel(n)}`,
    glyph: ASSOCIATION_GLYPH,
    association: true,
    symmetric: true,
    typeKey: n.typeKey,
    ...(n.color ? { color: n.color } : {}),
    ...(n.claim ? { claim: n.claim } : {}),
  }
}

/**
 * True when `next` would change nothing on an element whose data is `current` (missing keys count).
 * Endpoints are compared too, except on collapsed association edges: the canvas re-adds those when a
 * participant changes, so their endpoints are not data to patch. (Cytoscape ignores source/target in
 * data(); a plain edge whose endpoints changed is removed and re-added by the canvas.)
 */
export function sameData(current: Record<string, unknown>, next: Record<string, unknown>): boolean {
  const association = current.association === true || next.association === true
  const ignore = (k: string) => association && (k === "source" || k === "target")
  const keys = new Set([...Object.keys(current), ...Object.keys(next)].filter((k) => !ignore(k)))
  return [...keys].every((k) => current[k] === next[k])
}

/** Keys present on the element but absent from the next data (Cytoscape's data() only merges). */
export function staleKeys(current: Record<string, unknown>, next: Record<string, unknown>): string[] {
  return Object.keys(current).filter((k) => !(k in next))
}
