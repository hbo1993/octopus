import { describe, expect, it } from "vitest"

import { movedGroups, movedTags } from "./moveNode"

describe("moving a card between columns", () => {
  it("replaces the value in the moved category only and keeps other categories", () => {
    const company = ["Unit8", "DGE", "Capgemini"]
    expect(movedGroups(["Unit8", "Steering"], company, "DGE")).toEqual(["DGE", "Steering"])
    expect(movedGroups(["Steering"], company, "DGE")).toEqual(["DGE", "Steering"])
    expect(movedGroups(["DGE", "Unit8", "Steering"], company, "Capgemini")).toEqual(["Capgemini", "Steering"]) // legacy multi-value fixed
    expect(movedGroups(["Unit8", "Steering"], company, "")).toEqual(["Steering"]) // Ungrouped clears the category only
  })

  it("puts the new MEDPICC tag first and drops the one it came from", () => {
    expect(movedTags(["champion", "metrics"], "champion", "economic_buyer")).toEqual(["economic_buyer", "metrics"])
    expect(movedTags([], "", "champion")).toEqual(["champion"])
    expect(movedTags(["champion", "metrics"], "champion", "")).toEqual([]) // Untagged
  })
})
