import { describe, expect, it } from "vitest"

import type { Neighbourhood, NeighbourhoodEdge, NeighbourhoodNode } from "./api"
import { collapsible, describeNode, filterView, mergeView, toCanvasElements } from "./view"

const INITIATIVE = "61616161-6161-4161-8161-616161616161"
const PERSON = "62626262-6262-4262-8262-626262626262"

function n(id: string, typeId: string, key: string): NeighbourhoodNode {
  return {
    id, display_name: `Synthetic ${key}`, depth: 0, expandable: false, is_draft: false,
    neighbour_count: 0, cross_group_neighbour_count: 0,
    type: { id: typeId, key, label: key, color: null },
  }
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

describe("toCanvasElements association collapse", () => {
  const ASSIGNMENT_T = "63636363-6363-4363-8363-636363636363"
  const fde = n("fde", PERSON, "person")
  const project = n("edu", INITIATIVE, "project")
  const assignment: NeighbourhoodNode = {
    ...n("as1", ASSIGNMENT_T, "assignment"),
    display_name: "Demo FDE A – Education Ontology",
    collapse: { source_id: "fde", target_id: "edu", edge_ids: ["p1", "p2"] },
  }
  const edge = (id: string, source: string, target: string): NeighbourhoodEdge => ({
    id,
    type_key: "assigned",
    source_id: source,
    target_id: target,
    label: "assigned",
    inverse_label: "has assignment",
    is_symmetric: false,
  })
  const hood = (nodes: NeighbourhoodNode[]): Neighbourhood => ({
    focus_id: "fde",
    nodes,
    edges: [edge("p1", "as1", "fde"), edge("p2", "as1", "edu"), edge("x", "fde", "edu")],
    truncated: false,
    total_nodes: nodes.length,
  })

  it("collapses an association only when both endpoints are in view", () => {
    const view = mergeView([{ mode: "all", data: hood([fde, project, assignment]) }])
    const { nodes, edges } = toCanvasElements(view)
    expect(nodes.find((c) => c.id === "as1")?.association).toEqual({ sourceId: "fde", targetId: "edu" })
    expect(edges.map((e) => e.id)).toEqual(["x"])

    const partial = mergeView([{ mode: "all", data: hood([fde, assignment]) }])
    const out = toCanvasElements(partial)
    expect(out.nodes.find((c) => c.id === "as1")?.association).toBeUndefined()
    expect(out.edges.map((e) => e.id)).toEqual(["p1"])
  })

  it("does not collapse when collapseAssociations is false", () => {
    const view = mergeView([{ mode: "all", data: hood([fde, project, assignment]) }])
    const { nodes, edges } = toCanvasElements(view, new Map(), { collapseAssociations: false })
    expect(nodes.find((c) => c.id === "as1")?.association).toBeUndefined()
    expect(edges.map((e) => e.id).sort()).toEqual(["p1", "p2", "x"])
  })

  it("never collapses the focused association", () => {
    const data = { ...hood([fde, project, assignment]), focus_id: "as1" }
    const view = mergeView([{ mode: "all", data }])
    const { nodes, edges } = toCanvasElements(view, new Map(), { focusId: "as1" })
    expect(nodes.find((c) => c.id === "as1")?.association).toBeUndefined()
    expect(edges.map((e) => e.id).sort()).toEqual(["p1", "p2", "x"])
    expect(collapsible(view, "as1").size).toBe(0)
    expect(collapsible(view, "fde").size).toBe(1)
    // The focus record is flagged, so its name stays on the canvas when zoomed far out.
    expect(nodes.find((c) => c.id === "as1")?.focus).toBe(true)
    expect(nodes.find((c) => c.id === "fde")?.focus).toBeUndefined()
  })

  it("keeps the association as a node when it has other relationships in view", () => {
    const other = n("pm", PERSON, "person")
    const data = hood([fde, project, assignment, other])
    data.edges.push(edge("p3", "as1", "pm"))
    const { nodes, edges } = toCanvasElements(mergeView([{ mode: "all", data }]))
    expect(nodes.find((c) => c.id === "as1")?.association).toBeUndefined()
    expect(edges.map((e) => e.id).sort()).toEqual(["p1", "p2", "p3", "x"])
  })
})

describe("mergeView order", () => {
  it("mergeView offers leading parts first so path nodes survive the cap", () => {
    const P = (id: string) => n(id, PERSON, "person")
    const pathPart: Neighbourhood = { focus_id: "p1", nodes: [P("p1"), P("p2")], edges: [], truncated: false, total_nodes: 2 }
    const hood: Neighbourhood = { focus_id: "a", nodes: ["a", "b", "c", "d", "e"].map(P), edges: [], truncated: false, total_nodes: 5 }
    const view = mergeView(
      [
        { mode: "all", data: pathPart },
        { mode: "all", data: hood },
      ],
      undefined,
      { cap: 3 },
    )
    expect([...view.nodes.keys()]).toEqual(["p1", "p2", "a"])
    expect(view.capped).toBe(true)
    expect(view.total).toBe(7)
  })
})

describe("power / interest", () => {
  const set: NeighbourhoodNode = { ...n(PERSON, "t-person", "person"), display_name: "Ada", power_interest: "keep_satisfied" }
  const unset: NeighbourhoodNode = { ...n(INITIATIVE, "t-person", "person"), display_name: "Bo" }
  const view = mergeView([{ mode: "all", data: { focus_id: PERSON, nodes: [set, unset], edges: [], truncated: false, total: 2 } as never }])

  it("draws a corner badge only when shown and only for nodes with a value", () => {
    const shown = toCanvasElements(view, new Map(), { powerInterest: true }).nodes
    expect(shown.find((node) => node.id === PERSON)?.cornerBadgeUrl).toMatch(/graph-badges\/keep_satisfied\.svg$/)
    expect(shown.find((node) => node.id === INITIATIVE)?.cornerBadgeUrl).toBeUndefined()
    const hidden = toCanvasElements(view, new Map(), { powerInterest: false }).nodes
    expect(hidden.every((node) => node.cornerBadgeUrl === undefined)).toBe(true)
    // Hiding changes nothing else about the nodes.
    expect(hidden).toEqual(shown.map((node) => {
      const copy = { ...node }
      delete copy.cornerBadgeUrl
      return copy
    }))
  })

  it("announces the value as text", () => {
    expect(describeNode(view, PERSON, false)).toContain("power / interest: Keep satisfied")
    expect(describeNode(view, INITIATIVE, false)).not.toContain("power / interest")
  })
})

describe("milestones are drawn like events", () => {
  const MILESTONE_T = "64646464-6464-4646-8464-646464646464"
  const link = (id: string, source: string, target: string): NeighbourhoodEdge => ({
    id, type_key: "contributes_to", source_id: source, target_id: target, label: "contributes to",
    inverse_label: "has contributor", is_symmetric: false,
  })
  const milestone: NeighbourhoodNode = {
    ...n("m1", MILESTONE_T, "milestone"), display_name: "Budget approved",
    milestone_status: "at_risk", starts_on: "2027-01-15",
  }

  it("puts a milestone linking two records on the line between them, with its type icon", () => {
    const view = mergeView([{ mode: "all", data: {
      focus_id: "a", nodes: [n("a", INITIATIVE, "initiative"), n("b", PERSON, "person"), milestone],
      edges: [link("l1", "m1", "a"), link("l2", "m1", "b")], truncated: false, total: 3,
    } as never }])
    const out = toCanvasElements(view, new Map([[MILESTONE_T, "flag"]]))
    const drawn = out.nodes.find((c) => c.id === "m1")!
    expect(drawn.association).toMatchObject({ sourceId: "a", targetId: "b" })
    expect(drawn.association?.title).toContain("Budget approved")
    expect(drawn.association?.title).toContain("at risk")
    expect(drawn.iconKey).toBe("flag")
    expect(out.edges.map((e) => e.id)).toEqual([]) // its two links are drawn as the one marked line
  })

  it("keeps a milestone linked to one record as a small node", () => {
    const view = mergeView([{ mode: "all", data: {
      focus_id: "a", nodes: [n("a", INITIATIVE, "initiative"), milestone],
      edges: [link("l1", "m1", "a")], truncated: false, total: 2,
    } as never }])
    const drawn = toCanvasElements(view).nodes.find((c) => c.id === "m1")!
    expect(drawn.association).toBeUndefined()
    expect(drawn.hub).toBe(true)
  })
})

describe("filterView hideUnlinked", () => {
  const link: NeighbourhoodEdge = { id: "e1", type_key: "works_on", source_id: "a", target_id: "b", label: "works on", inverse_label: "has", is_symmetric: false }
  const view = mergeView([{ mode: "all", data: { focus_id: "a", nodes: [n("a", PERSON, "person"), n("b", INITIATIVE, "project"), n("c", PERSON, "person"), n("d", PERSON, "person")], edges: [link], truncated: false, total_nodes: 4 } }])
  const base = { nodeTypes: new Set<string>(), relationshipTypes: new Set<string>() }

  it("hides records with no relationship in view, except kept ones", () => {
    const shown = filterView(view, { ...base, hideUnlinked: true }, undefined, new Set(["d"]))
    expect([...shown.nodes.keys()].sort()).toEqual(["a", "b", "d"])
  })

  it("counts only relationships still shown after the other filters", () => {
    const shown = filterView(view, { ...base, relationshipTypes: new Set(["works_on"]), hideUnlinked: true })
    expect(shown.nodes.size).toBe(0)
  })

  it("shows every record when the filter is off", () => {
    expect(filterView(view, base).nodes.size).toBe(4)
  })
})
