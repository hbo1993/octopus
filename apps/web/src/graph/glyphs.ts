/** Shared canvas glyph constants (library-agnostic). */

/** UI_DESIGN §3b: "up to two badge glyphs". */
export const MAX_BADGES = 2
/** Midpoint glyph of a collapsed association edge (UI_DESIGN §3b). */
export const ASSOCIATION_GLYPH = "⬡"

/**
 * Text glyph for an icon key, used where the canvas can only draw text (the midpoint of a collapsed event
 * edge: Cytoscape edges carry no images). Unlisted keys fall back to a filled dot.
 */
const ICON_GLYPHS: Record<string, string> = {
  "app-window": "🗔", award: "🏅", banknote: "💵", "book-open": "📖", box: "📦", briefcase: "💼", bug: "🐞",
  "building-2": "🏢", calendar: "📅", "chart-line": "📈", circle: "●", "clipboard-list": "📋", cloud: "☁", cpu: "⚙",
  database: "🗄", factory: "🏭", "file-signature": "✍", "file-text": "📄", flag: "⚑", "folder-kanban": "🗂",
  gavel: "⚖", globe: "🌐", "graduation-cap": "🎓", handshake: "🤝", landmark: "🏛", layers: "☰", lightbulb: "💡",
  "link-2": "🔗", mail: "✉", "map-pin": "📍", "message-square": "💬", network: "🕸", package: "📦", phone: "📞",
  receipt: "🧾", rocket: "🚀", scale: "⚖", server: "🖥", shield: "🛡", sparkles: "✨", tag: "🏷", target: "◎",
  "triangle-alert": "⚠", user: "👤", "user-cog": "👤", users: "👥", wrench: "🔧",
}

export function iconGlyph(key: string): string {
  return ICON_GLYPHS[key] ?? "●"
}
