import { describe, expect, it } from "vitest"

import type { NeighbourhoodNode } from "./api"
import { filterView, groupFilterKey, hiddenByGroup, type GraphView } from "./view"

const person = (id: string, groups: string[], power_interest: NeighbourhoodNode["power_interest"] = null) =>
  ({ id, groups, power_interest, type: { id: "t-person", key: "person", label: "Person" } }) as unknown as NeighbourhoodNode

describe("group filters", () => {
  const base = { nodeTypes: new Set<string>(), relationshipTypes: new Set<string>() }

  it("hides a record with a hidden company, whatever the letter case", () => {
    const filters = { ...base, hiddenGroups: new Set([groupFilterKey("group", "Unit8")]) }
    expect(hiddenByGroup(filters, person("a", ["unit8"]))).toBe(true)
    expect(hiddenByGroup(filters, person("b", ["DGE"]))).toBe(false)
    expect(hiddenByGroup(base, person("c", ["Unit8"]))).toBe(false)
  })

  it("hides a record with a hidden power / interest value", () => {
    const filters = { ...base, hiddenGroups: new Set([groupFilterKey("power", "monitor")]) }
    expect(hiddenByGroup(filters, person("a", [], "monitor"))).toBe(true)
    expect(hiddenByGroup(filters, person("b", [], "manage_closely"))).toBe(false)
  })

  it("drops hidden records and their links from the view", () => {
    const view = {
      nodes: new Map([["a", person("a", ["Unit8"])], ["b", person("b", ["DGE"])]]),
      edges: new Map([["e", { id: "e", source_id: "a", target_id: "b", type_key: "works_with" }]]),
    } as unknown as GraphView
    const out = filterView(view, { ...base, hiddenGroups: new Set([groupFilterKey("group", "unit8")]) })
    expect([...out.nodes.keys()]).toEqual(["b"])
    expect(out.edges.size).toBe(0)
  })
})
