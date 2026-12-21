/**
 * Semantic zoom: three detail bands from the Cytoscape zoom level (1 = 100%, font sizes in model px).
 * - far: shapes, icons, colours and badge images only; names only on hovered, selected, keyboard-active,
 *   Octopilot-context, AI-highlighted, path and focus nodes; no secondary lines; no edge labels.
 * - normal: names, badges and edge labels per the Edge labels preference; secondary lines only on hovered,
 *   selected or keyboard-active nodes.
 * - close: everything (names, secondary lines, edge labels when enabled).
 * Each boundary has separate enter and exit levels (hysteresis), so a zoom hovering near one never flickers. The
 * canvas restyles only when the band changes.
 */
export type ZoomBand = "far" | "normal" | "close"

/** Below FAR_ENTER the view turns far; it returns to normal only above FAR_EXIT (names at 13 px read ≥ ~6 px). */
export const FAR_ENTER = 0.45
export const FAR_EXIT = 0.55
/** At or above CLOSE_ENTER secondary lines (11 px) appear everywhere; they hide again below CLOSE_EXIT. */
export const CLOSE_ENTER = 0.9
export const CLOSE_EXIT = 0.8

/** The band for `zoom`, given the current band (none: the band without hysteresis, split at the midpoints). */
export function zoomBand(zoom: number, current?: ZoomBand): ZoomBand {
  if (!current) {
    if (zoom < (FAR_ENTER + FAR_EXIT) / 2) return "far"
    return zoom >= (CLOSE_ENTER + CLOSE_EXIT) / 2 ? "close" : "normal"
  }
  if (current === "far") {
    if (zoom <= FAR_EXIT) return "far"
    return zoom >= CLOSE_ENTER ? "close" : "normal"
  }
  if (current === "close") {
    if (zoom >= CLOSE_EXIT) return "close"
    return zoom < FAR_ENTER ? "far" : "normal"
  }
  if (zoom < FAR_ENTER) return "far"
  return zoom >= CLOSE_ENTER ? "close" : "normal"
}
