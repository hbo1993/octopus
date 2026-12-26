import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { GRAPH_ICON_KEYS, graphIconFile, iconInkFor } from "../src/graph/iconSet.ts"
import { badgesDir, graphIconSvgs, iconsDir, powerInterestBadgeSvgs } from "./graphIcons.ts"

describe("graph icon files (Cytoscape node images)", () => {
  it("committed SVGs match the generator (run `pnpm bench:icons` after changing the icon set)", () => {
    const expected = graphIconSvgs()
    expect(readdirSync(iconsDir).filter((f) => f.endsWith(".svg")).sort()).toEqual(Object.keys(expected).sort())
    for (const [file, svg] of Object.entries(expected)) expect(readFileSync(path.join(iconsDir, file), "utf8"), file).toBe(svg)
  })

  it("are static SVG markup only: no scripts, event handlers, external references or data URIs", () => {
    for (const svg of Object.values(graphIconSvgs())) {
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
      expect(svg).not.toMatch(/<script|\son\w+=|href=|data:|url\(/i)
    }
  })

  it("covers every key in both inks; ink follows fill contrast", () => {
    for (const key of GRAPH_ICON_KEYS) {
      expect(graphIconSvgs()[graphIconFile(key, "light")]).toBeDefined()
      expect(graphIconSvgs()[graphIconFile(key, "dark")]).toBeDefined()
    }
    expect(iconInkFor("#1343f0")).toBe("light")
    expect(iconInkFor("#ca8a04")).toBe("dark")
    expect(iconInkFor(null)).toBe("light")
  })

  it("power / interest and team badges match the generator, one distinct glyph per value, static markup only", () => {
    const expected = powerInterestBadgeSvgs()
    expect(Object.keys(expected).sort()).toEqual(["keep_informed.svg", "keep_satisfied.svg", "manage_closely.svg", "monitor.svg", "team-mark.svg", "team.svg"])
    expect(readdirSync(badgesDir).filter((f) => f.endsWith(".svg")).sort()).toEqual(Object.keys(expected).sort())
    for (const [file, svg] of Object.entries(expected)) {
      expect(readFileSync(path.join(badgesDir, file), "utf8"), file).toBe(svg)
      expect(svg).not.toMatch(/<script|\son\w+=|href=|data:|url\(/i)
    }
    expect(new Set(Object.values(expected)).size).toBe(6)
  })
})
