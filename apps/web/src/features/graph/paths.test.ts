import { describe, expect, it } from "vitest"

import type { GraphPath, NeighbourhoodEdge } from "./api"
import { pathElementIds, pathSentence } from "./paths"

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
})
