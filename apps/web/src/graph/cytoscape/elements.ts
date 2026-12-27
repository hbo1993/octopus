import { shade } from "../appearance"
import { ASSOCIATION_GLYPH, MAX_BADGES } from "../glyphs"
import { graphIconFile, iconInkFor, iconKeyOrFallback, isNoColor } from "../iconSet"
import type { CanvasClaimMark, CanvasEdge, CanvasNode } from "../types"

/** Compact ClaimMarks text (UI_DESIGN §1.3); the outline part lives in the stylesheet. */
const CLAIM_TEXT: Record<CanvasClaimMark, string> = {
  pending: "Pending ·",
  disputed: "⚠",
}

/** Longest name drawn on the canvas; the full name stays in the inspector and path panel. */
export const MAX_LABEL_GRAPHEMES = 32

const FSI = "\u2068"
const PDI = "\u2069"

let segmenter: Intl.Segmenter | undefined

/**
 * Cytoscape draws one label per node, so badge glyphs and the claim mark lead the name. The name is
 * truncated here, at its logical end, to MAX_LABEL_GRAPHEMES graphemes, trailing whitespace trimmed before the
 * "…" (the stylesheet never ellipsises,
 * since Cytoscape would cut a right-to-left name on the wrong side). A truncated name, or one preceded by
 * marks, is wrapped in a first-strong isolate so its direction never reorders the marks or the "…".
 * Short names without marks keep their plain label.
 */
function compactLabel(label: string, isolate = false): string {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" })
  const graphemes = [...segmenter.segment(label)].map((s) => s.segment)
  const truncated = graphemes.length > MAX_LABEL_GRAPHEMES
  if (!truncated && !isolate) return label
  return `${FSI}${truncated ? `${graphemes.slice(0, MAX_LABEL_GRAPHEMES).join("").trimEnd()}…` : label}${PDI}`
}

export function nodeLabel(n: CanvasNode): string {
  const marks = [...(n.badges ?? []).slice(0, MAX_BADGES), ...(n.claim ? [CLAIM_TEXT[n.claim]] : [])]
  const name = compactLabel(n.label, marks.length > 0)
  return marks.length ? `${marks.join(" ")} ${name}` : name
}

/**
 * Same-origin icon file for a node (public/graph-icons, generated from the bundled icon set), so the
 * canvas draws it as a background image under `img-src 'self'` without `data:` URIs (UI_DESIGN §4.9).
 */
export function iconUrl(key: string, color: string | null): string {
  return `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(key), iconInkFor(color))}`
}

/** The Unit8 mark's two white dots, drawn as the icon of the team's own people (bench/graphIcons.ts). */
export const TEAM_MARK_URL = `${import.meta.env.BASE_URL}graph-badges/team-mark.svg`

/** Optional display fields only appear when set, so production nodes keep exactly their CP3 data. */
export function nodeData(n: CanvasNode): Record<string, unknown> {
  return {
    id: n.id,
    // The name only: Cytoscape cannot style one line of a label differently, so the secondary line is drawn
    // smaller and muted by the canvas's HTML overlay (sublabels.ts) from `sublabel`.
    label: nodeLabel(n),
    ...(n.secondaryLabel ? { sublabel: compactLabel(n.secondaryLabel) } : {}),
    typeKey: n.typeKey,
    draft: n.isDraft,
    ...(n.focus ? { focus: true } : {}),
    ...(n.color && !isNoColor(n.color) ? { color: n.color } : {}),
    ...(isNoColor(n.color) ? { noColor: true } : {}),
    ...(n.shape ? { shape: n.shape } : {}),
    ...(n.look ? {
      w: n.look.width, h: n.look.height, iconPx: n.look.iconPx,
      ...(n.look.border !== "none" ? { border: n.look.border } : {}),
      ...(n.look.fill !== "solid" ? { fill: n.look.fill } : {}),
      ...(n.look.hideLabel ? { hideLabel: true } : {}),
      // Borders and outlines use a darker shade of the type colour: never a harsh black line.
      ...(n.color && !isNoColor(n.color) && (n.look.border !== "none" || n.look.fill !== "solid") ? { edgeColor: shade(n.color) } : {}),
    } : {}),
    ...(n.claim ? { claim: n.claim } : {}),
    ...(n.iconKey ? { icon: n.iconKey, iconUrl: iconUrl(n.iconKey, n.color) } : {}),
    // No colour: the icon ink follows the canvas (light or dark), chosen by the stylesheet.
    ...(n.iconKey && (isNoColor(n.color) || (n.look && n.look.fill !== "solid")) ? {
      iconUrlLight: `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(n.iconKey), "light")}`,
      iconUrlDark: `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(n.iconKey), "dark")}`,
    } : {}),
    ...(n.cornerBadgeUrl ? { badgeUrl: n.cornerBadgeUrl } : {}),
    ...(n.hub ? { hub: true } : {}),
    ...(n.eventNode ? { eventNode: true } : {}),
    // The team's own people: the node is the Unit8 mark (black disc from the stylesheet, white dots here), in every theme.
    ...(n.team ? { team: true, iconUrl: TEAM_MARK_URL, iconUrlLight: TEAM_MARK_URL, iconUrlDark: TEAM_MARK_URL } : {}),
    ...(n.mergedCount ? { mergedCount: n.mergedCount } : {}),
  }
}

export function edgeData(e: CanvasEdge): Record<string, unknown> {
  return {
    id: e.id, source: e.source, target: e.target, label: e.label, symmetric: e.symmetric,
    ...(e.color ? { color: e.color } : {}),
    ...(e.planned ? { planned: true } : {}),
    ...(e.eventLink ? { eventLink: true } : {}),
  }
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
    // With an icon the hexagon is drawn around it, so the hover text is the title alone.
    label: n.iconKey ? n.association.title ?? nodeLabel(n) : `${n.association.glyph ?? ASSOCIATION_GLYPH} ${n.association.title ?? nodeLabel(n)}`,
    glyph: n.association.glyph ?? ASSOCIATION_GLYPH,
    association: true,
    ...(n.association.planned ? { planned: true } : {}),
    ...(n.mergedCount ? { mergedCount: n.mergedCount } : {}),
    // The small icon badge drawn next to the ○ (the association's type icon, or an event's channel icon).
    ...(n.iconKey ? {
      badgeIcon: iconUrl(n.iconKey, n.color ?? null),
      ...(n.color && !isNoColor(n.color) ? { badgeColor: n.color } : {}),
      ...(isNoColor(n.color) ? {
        badgeIconLight: `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(n.iconKey), "light")}`,
        badgeIconDark: `${import.meta.env.BASE_URL}graph-icons/${graphIconFile(iconKeyOrFallback(n.iconKey), "dark")}`,
      } : {}),
    } : {}),
    symmetric: true,
    typeKey: n.typeKey,
    ...(n.color && !isNoColor(n.color) ? { color: n.color } : {}),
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
