import { describe, expect, it } from "vitest"

import type { GraphPath, GraphPaths, NeighbourhoodEdge } from "./api"
import { emptyPathsCopy, pathElementIds, pathSentence, pathsAnnouncement } from "./paths"

const nodes = new Map([
  ["fde", { display_name: "Demo FDE A" }],
  ["pm", { display_name: "Demo PM" }],
  ["edu", { display_name: "Education Ontology" }],
  ["peer", { display_name: "Demo FDE B" }],
])
const edge = (id: string, source: string, target: string, label: string, inverse: string, symmetric = false): NeighbourhoodEdge => ({
  id,
  type_key: id,
  source_id: source,
  target_id: target,
  label,
  inverse_label: inverse,
  is_symmetric: symmetric,
})
const edges = new Map([
  ["e2", edge("e2", "fde", "pm", "reports to", "manages")],
  ["e1", edge("e1", "pm", "edu", "leads", "is led by")],
  ["e9", edge("e9", "peer", "fde", "works with", "works with", true)],
])

describe("paths", () => {
  it("pathSentence reads along the path", () => {
    const along: GraphPath = { node_ids: ["fde", "pm", "edu"], relationship_ids: ["e2", "e1"] }
    expect(pathSentence(along, nodes, edges)).toBe("Demo FDE A → reports to → Demo PM → leads → Education Ontology")
    const against: GraphPath = { node_ids: ["edu", "pm"], relationship_ids: ["e1"] }
    expect(pathSentence(against, nodes, edges)).toBe("Education Ontology → is led by → Demo PM")
    const symmetric: GraphPath = { node_ids: ["fde", "peer"], relationship_ids: ["e9"] }
    expect(pathSentence(symmetric, nodes, edges)).toBe("Demo FDE A → works with → Demo FDE B")
  })

  it("pathElementIds interleaves nodes and edges", () => {
    expect(pathElementIds({ node_ids: ["fde", "pm", "edu"], relationship_ids: ["e2", "e1"] })).toEqual(["fde", "e2", "pm", "e1", "edu"])
  })

  const result = (truncated: boolean, paths: GraphPath[]): GraphPaths => ({
    from_id: "fde",
    to_id: "edu",
    max_length: 4,
    paths,
    nodes: [],
    edges: [],
    truncated,
  })
  const one: GraphPath = { node_ids: ["fde", "pm", "edu"], relationship_ids: ["e2", "e1"] }

  it("pathsAnnouncement adds the may-exist caveat only when the search was cut short", () => {
    expect(pathsAnnouncement(result(false, [one]), "Demo FDE A", "Education Ontology")).toBe(
      "1 path between Demo FDE A and Education Ontology. The shortest has 2 steps.",
    )
    expect(pathsAnnouncement(result(true, [one]), "Demo FDE A", "Education Ontology")).toBe(
      "1 path between Demo FDE A and Education Ontology. The shortest has 2 steps. The search hit its limits, so other connections may exist.",
    )
  })

  it("truncated copy is generic: it names the search limits, not well-connected entities", () => {
    const copy = emptyPathsCopy(result(true, []))
    expect(copy).toBe("No connection found within the search limits. The search hit its limits, so a connection may still exist.")
    expect(copy).not.toMatch(/well-connected/i)
    expect(copy).not.toMatch(/not connected/i)
    expect(emptyPathsCopy(result(false, []))).toBe("No connection found within 4 steps.")
  })
})
