import { describe, expect, it } from "vitest"

import type { CanvasNode } from "../types"
import { associationEdgeData, edgeData, MAX_LABEL_GRAPHEMES, nodeLabel, sameData } from "./elements"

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

  it("returns a short name without marks unchanged", () => {
    expect(nodeLabel({ ...base, label: "Demo PM" })).toBe("Demo PM")
  })
})
