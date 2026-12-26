import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as lucide from "lucide-react"
import { createElement, type ComponentType } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { GRAPH_ICON_KEYS, graphIconFile, ICON_INKS, type IconInk } from "../src/graph/iconSet.ts"

/**
 * Generates the same-origin SVG files the Cytoscape canvas uses as node background images
 * (UI_DESIGN §4.9: `img-src 'self'`, no `data:` URIs). One file per (icon key, ink); glyphs come from
 * lucide-react, the same set React Flow renders inline. Regenerate with `pnpm --dir apps/web bench:icons`;
 * a test fails if the committed files drift.
 */
export const iconsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/graph-icons")

/** Power / interest badges (public/graph-badges): a white glyph on a coloured disc with a white ring. */
export const badgesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/graph-badges")
export const POWER_INTEREST_BADGES = {
  manage_closely: { icon: "star", color: "#B91C1C" },
  keep_satisfied: { icon: "thumbs-up", color: "#B45309" },
  keep_informed: { icon: "megaphone", color: "#0F766E" },
  monitor: { icon: "eye", color: "#475569" },
} as const

const pascal = (key: string) => key.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase())

export function graphIconSvgs(): Record<string, string> {
  const out: Record<string, string> = {}
  const icons = lucide as unknown as Record<string, ComponentType<Record<string, unknown>>>
  for (const key of GRAPH_ICON_KEYS) {
    const Icon = icons[pascal(key)]
    if (!Icon) throw new Error(`lucide-react has no icon for ${key}`)
    for (const ink of Object.keys(ICON_INKS) as IconInk[]) {
      out[graphIconFile(key, ink)] = `${renderToStaticMarkup(createElement(Icon, { size: 24, color: ICON_INKS[ink], strokeWidth: 2 }))}\n`
    }
  }
  return out
}

export function powerInterestBadgeSvgs(): Record<string, string> {
  const out: Record<string, string> = {}
  const icons = lucide as unknown as Record<string, ComponentType<Record<string, unknown>>>
  for (const [key, { icon, color }] of Object.entries(POWER_INTEREST_BADGES)) {
    const Icon = icons[pascal(icon)]
    if (!Icon) throw new Error(`lucide-react has no icon for ${icon}`)
    const glyph = renderToStaticMarkup(createElement(Icon, { size: 14, x: 5, y: 5, color: "#ffffff", strokeWidth: 2.5 }))
    out[`${key}.svg`] =
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">` +
      `<circle cx="12" cy="12" r="11" fill="${color}" stroke="#ffffff" stroke-width="2"/>${glyph}</svg>\n`
  }
  // The team's own people: the Unit8 mark, two white dots on a black disc (see TEAM_BADGE_URL in features/graph/view.ts).
  out["team.svg"] =
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">` +
    `<circle cx="16" cy="16" r="14.75" fill="#000000" stroke="#FFFFFF" stroke-width="2.5"/>` +
    `<circle cx="16" cy="10.8" r="5.2" fill="#FFFFFF"/><circle cx="16" cy="21.2" r="5.2" fill="#FFFFFF"/></svg>\n`
  // The same two dots alone: the icon drawn inside the team's nodes, whose black disc and white rim come from the stylesheet.
  out["team-mark.svg"] =
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">` +
    `<circle cx="16" cy="10.8" r="5.2" fill="#FFFFFF"/><circle cx="16" cy="21.2" r="5.2" fill="#FFFFFF"/></svg>\n`
  return out
}

function writeAll(dir: string, files: Record<string, string>) {
  mkdirSync(dir, { recursive: true })
  for (const f of readdirSync(dir)) if (f.endsWith(".svg")) rmSync(path.join(dir, f))
  for (const [file, svg] of Object.entries(files)) writeFileSync(path.join(dir, file), svg)
}

function main() {
  writeAll(iconsDir, graphIconSvgs())
  writeAll(badgesDir, powerInterestBadgeSvgs())
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
