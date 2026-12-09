import { describe, expect, it } from "vitest"

import type { NeighbourhoodNode } from "./api"
import { mergeView, toCanvasElements } from "./view"

const INITIATIVE = "61616161-6161-4161-8161-616161616161"
const PERSON = "62626262-6262-4262-8262-626262626262"

function n(id: string, typeId: string, key: string): NeighbourhoodNode {
  return { id, display_name: `Synthetic ${key}`, depth: 0, expandable: false, is_draft: false, type: { id: typeId, key, label: key, color: null } }
}

describe("toCanvasElements", () => {
  it("maps the node type icon to CanvasNode.iconKey", () => {
    const view = mergeView([
      {
        mode: "all",
        data: {
          focus_id: "a",
          nodes: [n("a", INITIATIVE, "initiative"), n("b", PERSON, "person")],
          edges: [],
          truncated: false,
          total: 2,
        } as never,
      },
    ])
    const icons = new Map<string, string | null>([
      [INITIATIVE, "briefcase"],
      [PERSON, null],
    ])
    const { nodes } = toCanvasElements(view, icons)
    expect(nodes.find((c) => c.id === "a")?.iconKey).toBe("briefcase")
    const person = nodes.find((c) => c.id === "b")!
    expect(person.iconKey).toBeUndefined()
    expect("iconKey" in person).toBe(false) // a type with icon: null gives no iconKey
  })

  it("draws no icon for unknown types or keys outside the curated set", () => {
    const view = mergeView([{ mode: "all", data: { focus_id: "a", nodes: [n("a", INITIATIVE, "initiative")], edges: [], truncated: false, total: 1 } as never }])
    expect(toCanvasElements(view).nodes[0].iconKey).toBeUndefined()
    expect(toCanvasElements(view, new Map([[INITIATIVE, "not-an-icon"]])).nodes[0].iconKey).toBeUndefined()
  })
})
