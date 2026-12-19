import { describe, expect, it } from "vitest"

import { movedGroups, movedTags } from "./moveNode"

describe("moving a card between columns", () => {
  it("moves a record from one group to another and keeps its other groups", () => {
    expect(movedGroups(["Unit8", "Steering"], "unit8", "DGE")).toEqual(["DGE", "Steering"])
    expect(movedGroups(["Steering"], "", "DGE")).toEqual(["DGE", "Steering"])
    expect(movedGroups(["DGE", "Unit8"], "Unit8", "dge")).toEqual(["dge"])
    expect(movedGroups(["Unit8", "Steering"], "Unit8", "")).toEqual([]) // Ungrouped
  })

  it("puts the new MEDPICC tag first and drops the one it came from", () => {
    expect(movedTags(["champion", "metrics"], "champion", "economic_buyer")).toEqual(["economic_buyer", "metrics"])
    expect(movedTags([], "", "champion")).toEqual(["champion"])
    expect(movedTags(["champion", "metrics"], "champion", "")).toEqual([]) // Untagged
  })
})
