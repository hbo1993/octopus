import { describe, expect, it } from "vitest"

import type { NeighbourhoodNode } from "./api"
import { isTeamMember, withoutTeamPowerInterest } from "./teamMember"
import type { GraphView } from "./view"

describe("isTeamMember", () => {
  const none = new Set<string>()

  it("counts records in the team group, case-insensitively", () => {
    expect(isTeamMember({ id: "a", groups: ["Client", "unit8"] }, "Unit8", none)).toBe(true)
    expect(isTeamMember({ id: "a", groups: [" UNIT8 "] }, "Unit8", none)).toBe(true)
  })

  it("counts a workspace member's own node even outside the team group", () => {
    expect(isTeamMember({ id: "me", groups: [] }, "Unit8", new Set(["me"]))).toBe(true)
  })

  it("leaves everyone else alone", () => {
    expect(isTeamMember({ id: "a", groups: ["Client"] }, "Unit8", none)).toBe(false)
    expect(isTeamMember({ id: "a" }, "Unit8", none)).toBe(false)
    expect(isTeamMember({ id: "a", groups: ["Unit8"] }, "", none)).toBe(false)
    expect(isTeamMember({ id: "a", groups: ["Unit8"] }, undefined, none)).toBe(false)
  })
})

describe("withoutTeamPowerInterest", () => {
  const node = (id: string, groups: string[]): NeighbourhoodNode =>
    ({ id, groups, power_interest: "manage_closely" }) as unknown as NeighbourhoodNode
  const view = (nodes: NeighbourhoodNode[]): GraphView =>
    ({ nodes: new Map(nodes.map((n) => [n.id, n])), edges: new Map(), capped: false, total: nodes.length }) as GraphView

  it("drops the value from team records only, without touching the input", () => {
    const input = view([node("team", ["Unit8"]), node("client", ["Client"])])
    const out = withoutTeamPowerInterest(input, (n) => isTeamMember(n, "Unit8", new Set()))
    expect(out.nodes.get("team")?.power_interest).toBeNull()
    expect(out.nodes.get("client")?.power_interest).toBe("manage_closely")
    expect(input.nodes.get("team")?.power_interest).toBe("manage_closely")
  })

  it("returns the same view when nothing changes", () => {
    const input = view([node("client", ["Client"])])
    expect(withoutTeamPowerInterest(input, () => false)).toBe(input)
  })
})
