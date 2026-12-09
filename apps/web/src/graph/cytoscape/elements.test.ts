import { describe, expect, it } from "vitest"

import { associationEdgeData, edgeData, sameData } from "./elements"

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
  it("production settings are fixed; the fast profile drops label boxes only above the size threshold", async () => {
    const { fcoseProfile, FAST_LABEL_AWARE_MAX } = await import("./layoutProfiles")
    expect(fcoseProfile(undefined, 5000)).toEqual({ quality: "default", randomize: false, nodeDimensionsIncludeLabels: true, initialEnergyOnIncremental: 0.3 })
    expect(fcoseProfile("default", 10)).toEqual(fcoseProfile(undefined, 10))
    expect(fcoseProfile("fast", FAST_LABEL_AWARE_MAX).nodeDimensionsIncludeLabels).toBe(true)
    expect(fcoseProfile("fast", FAST_LABEL_AWARE_MAX + 1).nodeDimensionsIncludeLabels).toBe(false)
  })
})
