import { describe, expect, it } from "vitest"

import type { CanvasNode } from "../types"
import { associationEdgeData, edgeData, MAX_LABEL_GRAPHEMES, nodeData, nodeLabel, sameData } from "./elements"

describe("sameData", () => {
  it("ignores endpoints only on collapsed association edges", () => {
    const assoc = associationEdgeData({ id: "as1", label: "Demo Assignment", typeKey: "assignment", color: null, isDraft: false, association: { sourceId: "a", targetId: "b" } })
    expect(sameData(assoc, { ...assoc, source: "x", target: "y" })).toBe(true)
    expect(sameData(assoc, { ...assoc, label: "changed" })).toBe(false)

    const plain = edgeData({ id: "e1", source: "a", target: "b", label: "leads", symmetric: false })
    expect(sameData(plain, { ...plain })).toBe(true)
    expect(sameData(plain, { ...plain, source: "x" })).toBe(false)
    expect(sameData(plain, { ...plain, target: "y" })).toBe(false)
  })
})

describe("fcoseProfile", () => {
  it("production profile is the tuned fcose: spectral start, low incremental energy, label-aware up to the threshold", async () => {
    const { fcoseProfile } = await import("./layoutProfiles")
    expect(fcoseProfile(300).nodeDimensionsIncludeLabels).toBe(true)
    expect(fcoseProfile(501).nodeDimensionsIncludeLabels).toBe(false)
    for (const n of [300, 501]) expect(fcoseProfile(n)).toMatchObject({ randomize: true, initialEnergyOnIncremental: 0.05 })
  })
})

describe("nodeLabel", () => {
  const graphemes = (s: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length
  const base: CanvasNode = { id: "a", label: "", typeKey: "person", color: null, isDraft: false }

  it("truncates long RTL names inside a bidi isolate", () => {
    const name = "عبد الرحمن بن محمد الهاشمي القرشي المكيي" // synthetic, 40 graphemes
    expect(graphemes(name)).toBe(40)
    const label = nodeLabel({ ...base, label: name })
    expect(label.startsWith("\u2068")).toBe(true)
    expect(label.endsWith("…\u2069")).toBe(true)
    expect(MAX_LABEL_GRAPHEMES).toBe(32)
    expect(graphemes(label.slice(1, label.indexOf("…")))).toBe(32)
  })

  it("marks precede the isolate", () => {
    const label = nodeLabel({ ...base, label: "عبد الرحمن", badges: ["★"], claim: "pending" })
    expect(label.indexOf("\u2068")).toBeGreaterThan(label.indexOf("Pending"))
    expect(label.indexOf("\u2068")).toBeGreaterThan(label.indexOf("★"))
    expect(label.endsWith("عبد الرحمن\u2069")).toBe(true)
  })

  it("truncates long LTR names at the end inside an isolate", () => {
    const name = "Demo Consultant Alexandria Montgomery Sm" // synthetic, 40 graphemes
    expect(graphemes(name)).toBe(40)
    expect(nodeLabel({ ...base, label: name })).toBe("\u2068Demo Consultant Alexandria Montg…\u2069")
  })

  it("trims trailing whitespace before the ellipsis", () => {
    // The 32nd grapheme is a space: no "word …".
    const name = "Demo Programme Office Lead Kent Region Team" // synthetic
    expect(name[31]).toBe(" ")
    expect(nodeLabel({ ...base, label: name })).toBe("\u2068Demo Programme Office Lead Kent…\u2069")
  })

  it("counts an emoji ZWJ sequence as one grapheme and never splits it", () => {
    const family = "\u{1F469}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"
    const name = `${family} ` + "Demo Team ".repeat(4) // 1 + 1 + 40 = 42 graphemes
    const label = nodeLabel({ ...base, label: name })
    expect(label.startsWith(`\u2068${family} Demo`)).toBe(true)
    expect(label.endsWith("…\u2069")).toBe(true)
    expect(graphemes(label.slice(1, label.indexOf("…")))).toBeLessThanOrEqual(MAX_LABEL_GRAPHEMES)
    // A family exactly at the cut stays whole: 31 Latin graphemes then the ZWJ sequence as the 32nd.
    const atCut = nodeLabel({ ...base, label: `${"x".repeat(31)}${family}${"y".repeat(5)}` })
    expect(atCut).toBe(`\u2068${"x".repeat(31)}${family}…\u2069`)
  })

  it("returns a short name without marks unchanged", () => {
    expect(nodeLabel({ ...base, label: "Demo PM" })).toBe("Demo PM")
  })
})

describe("corner badge", () => {
  const base: CanvasNode = { id: "n1", label: "Ada", typeKey: "person", color: null, isDraft: false, iconKey: "user" }
  it("adds badgeUrl next to the icon and leaves the label alone", () => {
    const data = nodeData({ ...base, cornerBadgeUrl: "/graph-badges/monitor.svg" })
    expect(data.badgeUrl).toBe("/graph-badges/monitor.svg")
    expect(data.label).toBe(nodeData(base).label)
    expect(nodeData(base)).not.toHaveProperty("badgeUrl")
  })
})
