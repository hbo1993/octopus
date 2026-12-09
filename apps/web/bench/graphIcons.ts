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

function main() {
  mkdirSync(iconsDir, { recursive: true })
  for (const f of readdirSync(iconsDir)) if (f.endsWith(".svg")) rmSync(path.join(iconsDir, f))
  for (const [file, svg] of Object.entries(graphIconSvgs())) writeFileSync(path.join(iconsDir, file), svg)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
