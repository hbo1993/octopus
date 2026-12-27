import type { StylesheetJson } from "cytoscape"

import { iconInkFor } from "../iconSet"
import type { ZoomBand } from "./semanticZoom"

/** Theme tokens read from CSS custom properties so light/dark restyles without re-layout. */
export interface CanvasTheme {
  fg: string
  fgMuted: string
  surface: string
  border: string
  accent: string
  focus: string
  /** Disputed claim outline (semantic warning token, AA in both themes). */
  warn: string
  font: string
}

/** Optional stylesheet inputs from the adapter props. */
export interface StyleOptions {
  /** lod.labelZoomThreshold: labels hide below this zoom level. */
  labelZoomThreshold?: number
  /** Show every relationship's label (the toolbar's Edge labels). Channel events keep only their icon. */
  edgeLabels?: boolean
  /** Semantic zoom band (semanticZoom.ts). Absent = "close": every label the other options allow. */
  band?: ZoomBand
}

export const NODE_FONT_SIZE = 13
/** The secondary line under a node's name (drawn by the HTML overlay, sublabels.ts). */
export const NODE_SUBLABEL_FONT_SIZE = 11
/**
 * Pixel backstop for node labels. nodeLabel already caps names at 32 graphemes; this only bounds wide scripts
 * and emoji. Generous enough that 32 Latin graphemes plus marks stay on one line at 12 px Inter.
 */
export const LABEL_MAX_WIDTH_PX = 280
const EDGE_FONT_SIZE = 11

const FALLBACK: CanvasTheme = {
  fg: "#18181b",
  fgMuted: "#626b79",
  surface: "#fafbfc",
  border: "#d4d8e0",
  accent: "#4f46e5",
  focus: "#4f46e5",
  warn: "#b45309",
  font: "Inter Variable, ui-sans-serif, system-ui, sans-serif",
}

type BadgeEle = { data: (key: string) => string | undefined }

/** Function-valued multi-image style: one array entry per background image, with or without a type icon. */
function perImage(withIcon: (ele: BadgeEle) => unknown[], badgeOnly: (ele: BadgeEle) => unknown[]): never {
  return ((ele: BadgeEle) => (ele.data("iconUrl") ? withIcon(ele) : badgeOnly(ele))) as never
}

/** The node's icon file; a node without colour takes the ink that reads on the canvas (light or dark). */
function iconFor(ink: "light" | "dark") {
  // No colour, tinted and outline fills sit on the canvas colour: the icon ink follows the canvas.
  return (ele: BadgeEle) =>
    (ele.data("noColor") || ele.data("fill") ? ele.data(ink === "light" ? "iconUrlLight" : "iconUrlDark") : undefined) ?? ele.data("iconUrl")
}

export function readCanvasTheme(root: HTMLElement = document.documentElement): CanvasTheme {
  const css = getComputedStyle(root)
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    fg: token("--fg", FALLBACK.fg),
    fgMuted: token("--fg-muted", FALLBACK.fgMuted),
    // The canvas colour itself, so label backdrops and node rings blend into the graph in both modes.
    surface: token("--canvas", token("--bg", FALLBACK.surface)),
    border: token("--border-strong", FALLBACK.border),
    accent: token("--ink", FALLBACK.accent),
    focus: token("--focus-ring", FALLBACK.focus),
    warn: token("--warn", FALLBACK.warn),
    font: FALLBACK.font,
  }
}

/**
 * Node colour = node type colour (fallback Unit8 blue), label = display name below the node so text
 * contrast never depends on the type colour. Draft nodes: dashed outline. Edges: arrowheads except
 * symmetric types; labels on hover, selection or keyboard focus.
 */
export function buildStylesheet(theme: CanvasTheme, options: StyleOptions = {}): StylesheetJson {
  const icon = iconFor(iconInkFor(theme.surface))
  // Cytoscape hides a label once its rendered size (font × zoom) drops below this, so a zoom
  // threshold costs no zoom listener or per-element class toggling.
  const lod = options.labelZoomThreshold
    ? [
        { selector: "node", style: { "min-zoomed-font-size": NODE_FONT_SIZE * options.labelZoomThreshold } },
        { selector: "edge", style: { "min-zoomed-font-size": EDGE_FONT_SIZE * options.labelZoomThreshold } },
      ]
    : []
  return [
    {
      selector: "node",
      style: {
        "background-color": theme.accent,
        width: 34,
        height: 34,
        label: "data(label)",
        color: theme.fg,
        "font-family": theme.font,
        "font-size": NODE_FONT_SIZE,
        "text-valign": "bottom",
        "text-halign": "center",
        "text-margin-y": 9,
        "font-weight": 600,
        // nodeLabel truncates at the logical end inside a bidi isolate; the library must not ellipsise (it would
        // cut RTL names on the wrong side). Over the px backstop a label wraps at whitespace only: Cytoscape's
        // "ellipsis" and "anywhere" modes split by UTF-16 code unit and would break emoji.
        "text-wrap": "wrap",
        "text-overflow-wrap": "whitespace",
        "text-max-width": `${LABEL_MAX_WIDTH_PX}px`,
        "text-background-color": theme.surface,
        "text-background-opacity": 0.85,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        "border-width": 2,
        "border-color": theme.surface,
        // Hover and selection fade in instead of snapping.
        "transition-property": "underlay-opacity, outline-opacity",
        "transition-duration": 0.14,
      },
    },
    { selector: "node[color]", style: { "background-color": "data(color)" } },
    // No colour: the graph's own background with an outline, so the type icon alone says what it is.
    { selector: "node[?noColor]", style: { "background-color": theme.surface, "border-width": 1.5, "border-color": theme.fgMuted } },
    // The node type's configured look: size, fill and border (the colour stays the type's own; borders use a
    // darker shade of it, never black). Selection and highlights are classes on top, so they never replace it.
    { selector: "node[w]", style: { width: "data(w)", height: "data(h)" } },
    { selector: 'node[fill = "tinted"]', style: { "background-opacity": 0.2, "border-width": 1.5, "border-color": theme.fgMuted } },
    { selector: 'node[fill = "tinted"][edgeColor]', style: { "border-color": "data(edgeColor)" } },
    { selector: 'node[fill = "outline"]', style: { "background-color": theme.surface, "border-width": 2, "border-color": theme.fgMuted } },
    { selector: 'node[fill = "outline"][edgeColor]', style: { "border-color": "data(edgeColor)" } },
    { selector: 'node[border = "solid"]', style: { "border-width": 2, "border-style": "solid", "border-color": theme.fgMuted } },
    { selector: 'node[border = "dashed"]', style: { "border-width": 2, "border-style": "dashed", "border-color": theme.fgMuted } },
    { selector: "node[border][edgeColor]", style: { "border-color": "data(edgeColor)" } },
    // Label hidden by the type: it still shows on hover, selection and keyboard focus.
    { selector: "node[?hideLabel]", style: { "text-opacity": 0, "text-background-opacity": 0 } },
    { selector: "node[?hideLabel].hover, node[?hideLabel].is-selected, node[?hideLabel].is-active", style: { "text-opacity": 1, "text-background-opacity": 0.85 } },
    { selector: "node[?draft]", style: { "border-style": "dashed", "border-color": theme.fgMuted, "border-width": 2.5 } },
    // Pinned: a slightly stronger ring in the canvas's muted ink, not black.
    { selector: "node.pinned", style: { "border-color": theme.fgMuted, "border-width": 1.5, "border-opacity": 0.35 } },
    // An event hub (a channel event with several participants): smaller than a record, its channel icon inside.
    // A channel event (meeting, call, email…): a small node showing only its channel icon, on the line between
    // its participants; its title and date show on hover, selection or keyboard focus.
    // Drawn like the collapsed marker on a line: the icon in a small hexagon, details on hover only.
    { selector: "node[?hub]", style: { shape: "hexagon", width: 19, height: 17, "font-size": NODE_FONT_SIZE - 1, "text-opacity": 0, "text-background-opacity": 0 } },
    // Events expanded (Filters): regular nodes, a little smaller, with their subject shown.
    { selector: "node[?eventNode]", style: { width: 26, height: 26, "font-size": NODE_FONT_SIZE - 1, "text-margin-y": 7 } },
    { selector: "node[?hub].hover, node[?hub].is-selected, node[?hub].is-active", style: { "text-opacity": 1, "text-background-opacity": 0.9 } },
    // Ontology encodings (optional CanvasNode fields; absent on CP3 production nodes).
    // cytoscape typings omit data() mappers for `shape`; the runtime supports them.
    { selector: "node[shape]", style: { shape: "data(shape)" as never } },
    // Ontology icon: a same-origin SVG file (public/graph-icons) drawn inside the shape.
    {
      selector: "node[iconUrl]",
      style: {
        "background-image": ((ele: BadgeEle) => icon(ele)) as never,
        "background-width": ((ele: BadgeEle) => `${ele.data("iconPx") ?? 19}px`) as never,
        "background-height": ((ele: BadgeEle) => `${ele.data("iconPx") ?? 19}px`) as never,
        "background-fit": "none",
        "background-clip": "none",
        "background-image-containment": "over",
      },
    },
    // Corner badge (for example power / interest): a second, smaller image on the node's top-right edge, mostly
    // clear of the icon. Background images never resize the node, so the layout stays put when a badge appears or
    // disappears; `bounds-expansion` keeps the overhang inside the redraw area.
    {
      selector: "node[badgeUrl]",
      style: {
        // Multi-image properties are per image: [icon, badge] with an icon, [badge] without one.
        "background-image": perImage((ele) => [icon(ele), ele.data("badgeUrl")], (ele) => [ele.data("badgeUrl")]),
        "background-width": perImage((ele) => [`${ele.data("iconPx") ?? 19}px`, "17px"], () => ["17px"]),
        "background-height": perImage((ele) => [`${ele.data("iconPx") ?? 19}px`, "17px"], () => ["17px"]),
        "background-position-x": perImage(() => ["50%", "100%"], () => ["100%"]),
        "background-position-y": perImage(() => ["50%", "0%"], () => ["0%"]),
        "background-offset-x": perImage(() => ["0px", "10px"], () => ["10px"]),
        "background-offset-y": perImage(() => ["0px", "-10px"], () => ["-10px"]),
        "background-fit": perImage(() => ["none", "none"], () => ["none"]),
        "background-clip": perImage(() => ["node", "none"], () => ["none"]),
        "background-image-containment": perImage(() => ["inside", "over"], () => ["over"]),
        "bounds-expansion": 10,
      },
    },
    // The team's own people: the node itself is the Unit8 mark, a black disc with a white rim (the two white
    // dots are its icon), so "our people" read at a glance in light and dark themes.
    {
      selector: "node[?team]",
      style: {
        "background-color": "#000000",
        "background-opacity": 1,
        "border-width": 2.5,
        "border-style": "solid",
        "border-color": "#FFFFFF",
        // The dots fill the node in the mark's own proportions (its 32px box spans the whole disc).
        "background-width": "100%",
        "background-height": "100%",
      },
    },
    { selector: 'node[claim = "pending"]', style: { "border-style": "dashed", "border-color": theme.fgMuted, "border-width": 2.5 } },
    { selector: 'node[claim = "disputed"]', style: { "border-color": theme.warn, "border-width": 3 } },
    { selector: "node[?hub][iconUrl]", style: { "background-width": "10px", "background-height": "10px" } },
    { selector: "node[?eventNode][iconUrl]", style: { "background-width": "14px", "background-height": "14px" } },
    {
      selector: "edge",
      style: {
        width: 1.25,
        // Muted foreground keeps edges ≥ 3:1 against the canvas in both themes.
        "line-color": theme.fgMuted,
        "target-arrow-color": theme.fgMuted,
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.8,
        "line-cap": "round",
        "curve-style": "bezier",
        "font-family": theme.font,
        "font-size": EDGE_FONT_SIZE,
        "font-weight": 500,
        color: theme.fgMuted,
        "text-background-color": theme.surface,
        "text-background-opacity": 0.95,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        "text-rotation": "autorotate",
      },
    },
    { selector: "edge[?symmetric]", style: { "target-arrow-shape": "none" } },
    ...(options.edgeLabels ? [{ selector: "edge", style: { label: "data(label)" } }] : []),
    // Collapsed association node: an undirected edge in the type colour with a ⬡ midpoint glyph.
    {
      selector: "edge[?association]",
      style: { label: "data(glyph)", "font-size": 16, width: 2, "line-style": "solid", "text-rotation": "none" },
    },
    { selector: "edge[color]", style: { "line-color": "data(color)", "target-arrow-color": "data(color)" } },
    { selector: 'edge[?association][claim = "pending"]', style: { "line-style": "dashed" } },
    // Links to a planned event: dotted until the event is confirmed (it has not happened yet).
    { selector: "edge[?planned]", style: { "line-style": "dotted", "line-dash-pattern": [2, 4] } },
    { selector: "edge.hover, edge.is-selected, edge.is-active", style: { label: "data(label)", color: theme.fg } },
    { selector: "edge.hover", style: { width: 2 } },
    // Hover: a faint halo in the node's own shape; no movement, no colour change.
    { selector: "node.hover", style: { "underlay-color": theme.fg, "underlay-opacity": 0.08, "underlay-padding": 6 } },
    // Octopilot's context record (when it isn't the selection): a quiet dashed indigo ring.
    { selector: "node.ov-ai", style: { "outline-width": 1.5, "outline-style": "dashed", "outline-color": theme.focus, "outline-offset": 4, "outline-opacity": 0.75 } },
    // Overlays (visual only). Highlight and path use the focus colour plus extra width, not colour alone.
    { selector: "node.ov-highlight, node.ov-path", style: { "border-width": 3, "border-color": theme.focus, "border-style": "solid" } },
    {
      selector: "edge.ov-highlight, edge.ov-path",
      style: { "line-color": theme.focus, "target-arrow-color": theme.focus, width: 3, label: "data(label)", color: theme.fg },
    },
    { selector: ".ov-halo", style: { "underlay-color": theme.focus, "underlay-opacity": 0.3, "underlay-padding": 8 } },
    {
      // Every selected node gets the same accent ring outside its own shape, plus a soft halo; its fill and
      // border stay the type's (not only the last one clicked).
      selector: "node.is-selected",
      style: {
        // A double indigo ring (two thin lines with a gap) a little outside the shape, over a faint halo.
        "outline-width": 5, "outline-style": "double", "outline-color": theme.focus, "outline-offset": 2.5, "outline-opacity": 1,
        "underlay-color": theme.focus, "underlay-opacity": 0.1, "underlay-padding": 10, "underlay-shape": "ellipse",
      },
    },
    { selector: "edge.is-selected", style: { "line-color": theme.focus, "target-arrow-color": theme.focus, width: 2.25 } },
    {
      // Keyboard-active node: an outline ring in the node's own shape (no square overlay).
      selector: "node.is-active",
      style: { "outline-width": 3, "outline-color": theme.focus, "outline-offset": 3, "outline-opacity": 0.6 },
    },
    // Suppress Cytoscape's default square press/active overlay.
    { selector: "node:active, edge:active", style: { "overlay-opacity": 0 } },
    { selector: "edge.is-active", style: { "line-color": theme.focus, "target-arrow-color": theme.focus, width: 3 } },
    { selector: "node.connect-invalid", style: { opacity: 0.35 } },
    // edgehandles interaction classes
    { selector: ".eh-hover, .eh-target", style: { "border-width": 3, "border-color": theme.focus } },
    { selector: ".eh-preview, .eh-ghost-edge", style: { "line-color": theme.focus, "target-arrow-color": theme.focus, "line-style": "dashed" } },
    { selector: ".eh-ghost-node", style: { opacity: 0, width: 1, height: 1, label: "" } },
    // Path view dimming: 25% plus a dotted pattern so the cue does not rely on contrast alone.
    { selector: "node.ov-dim", style: { opacity: 0.25, "border-style": "dotted" } },
    { selector: "edge.ov-dim", style: { opacity: 0.25, "line-style": "dotted" } },
    ...lod,
    ...(options.band === "far" ? farRules() : []),
    // An association or event drawn with its icon in a hexagon (HTML layer): no text glyph; its title on hover
    // sits above the hexagon.
    { selector: "edge[?association][badgeIcon]", style: { label: "" } },
    { selector: "edge[?association][badgeIcon].hover, edge[?association][badgeIcon].is-selected, edge[?association][badgeIcon].is-active",
      style: { label: "data(label)", "text-margin-y": -15 } },
    // Merged events: only the marker and its count bubble stay on the canvas. The long "3 emails, latest · title ·
    // date" text shows on hover alone (not while selected, where it would sit over neighbouring nodes and edges).
    { selector: "edge[?association][mergedCount]", style: { label: "data(glyph)" } },
    { selector: "edge[?association][mergedCount][badgeIcon]", style: { label: "" } },
    { selector: "edge[?association][mergedCount].hover", style: { label: "data(label)" } },
    { selector: "node[?hub][mergedCount]", style: { "text-opacity": 0, "text-background-opacity": 0 } },
    { selector: "node[?hub][mergedCount].hover", style: { "text-opacity": 1, "text-background-opacity": 0.9 } },
    // Last, so no hover, selection, path or Edge labels rule brings it back: links to an event all read
    // "involves"; the event's own icon says what it is.
    { selector: "edge[?eventLink]", style: { label: "" } },
  ]
}

/**
 * Zoomed far out: names hide except on the nodes that matter now (hovered, selected, keyboard-active, Octopilot's
 * context, AI highlights and paths, the focus record), and relationship labels hide except on hover, selection or
 * keyboard focus. Shapes, icons, colours, corner badges and association markers stay. Types whose label is hidden
 * keep their own rule (hover, selection, keyboard focus only).
 */
function farRules(): StylesheetJson {
  const reveal = { "text-opacity": 1, "text-background-opacity": 0.85 }
  const important = ["ov-ai", "ov-highlight", "ov-path"].map((c) => `node[!hideLabel][!hub].${c}`)
  return [
    { selector: "node", style: { "text-opacity": 0, "text-background-opacity": 0 } },
    { selector: ["node.hover", "node.is-selected", "node.is-active", "node[!hideLabel][!hub][?focus]", ...important].join(", "), style: reveal },
    { selector: "edge[!association]", style: { label: "" } },
    { selector: "edge[!association].hover, edge[!association].is-selected, edge[!association].is-active", style: { label: "data(label)" } },
  ]
}
