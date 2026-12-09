import type { StylesheetJson } from "cytoscape"

/** Theme tokens read from CSS custom properties so light/dark restyles without re-layout. */
export interface CanvasTheme {
  fg: string
  fgMuted: string
  surface: string
  border: string
  accent: string
  focus: string
  font: string
}

const FALLBACK: CanvasTheme = {
  fg: "#0a0a0a",
  fgMuted: "#606266",
  surface: "#ffffff",
  border: "#b5b5b5",
  accent: "#1343f0",
  focus: "#1343f0",
  font: "Inter Variable, ui-sans-serif, system-ui, sans-serif",
}

export function readCanvasTheme(root: HTMLElement = document.documentElement): CanvasTheme {
  const css = getComputedStyle(root)
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    fg: token("--fg", FALLBACK.fg),
    fgMuted: token("--fg-muted", FALLBACK.fgMuted),
    surface: token("--surface-1", FALLBACK.surface),
    border: token("--border-strong", FALLBACK.border),
    accent: token("--ink", FALLBACK.accent),
    focus: token("--focus-ring", FALLBACK.focus),
    font: FALLBACK.font,
  }
}

/**
 * Node colour = node type colour (fallback Unit8 blue), label = display name below the node so text
 * contrast never depends on the type colour. Draft nodes: dashed outline. Edges: arrowheads except
 * symmetric types; labels on hover, selection or keyboard focus.
 */
export function buildStylesheet(theme: CanvasTheme): StylesheetJson {
  return [
    {
      selector: "node",
      style: {
        "background-color": theme.accent,
        width: 28,
        height: 28,
        label: "data(label)",
        color: theme.fg,
        "font-family": theme.font,
        "font-size": 12,
        "text-valign": "bottom",
        "text-halign": "center",
        "text-margin-y": 6,
        "text-wrap": "ellipsis",
        "text-max-width": "160px",
        "text-background-color": theme.surface,
        "text-background-opacity": 0.85,
        "text-background-padding": "2px",
        "text-background-shape": "roundrectangle",
        "border-width": 2,
        "border-color": theme.surface,
      },
    },
    { selector: "node[color]", style: { "background-color": "data(color)" } },
    { selector: "node[?draft]", style: { "border-style": "dashed", "border-color": theme.fgMuted, "border-width": 2.5 } },
    { selector: "node.pinned", style: { "border-color": theme.fg } },
    {
      selector: "edge",
      style: {
        width: 1.5,
        // Muted foreground keeps edges ≥ 3:1 against the canvas in both themes.
        "line-color": theme.fgMuted,
        "target-arrow-color": theme.fgMuted,
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.9,
        "curve-style": "bezier",
        "font-family": theme.font,
        "font-size": 11,
        color: theme.fg,
        "text-background-color": theme.surface,
        "text-background-opacity": 0.9,
        "text-background-padding": "2px",
        "text-rotation": "autorotate",
      },
    },
    { selector: "edge[?symmetric]", style: { "target-arrow-shape": "none" } },
    { selector: "edge.hover, edge.is-selected, edge.is-active", style: { label: "data(label)" } },
    {
      selector: "node.is-selected",
      style: { "border-width": 3, "border-color": theme.focus, "border-style": "solid" },
    },
    { selector: "edge.is-selected", style: { "line-color": theme.focus, "target-arrow-color": theme.focus, width: 2.5 } },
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
  ]
}
