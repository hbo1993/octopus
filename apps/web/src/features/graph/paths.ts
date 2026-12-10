import type { GraphPath, GraphPaths, NeighbourhoodEdge } from "./api"
import type { ViewPart } from "./view"

/**
 * A path read along its walk: "Demo FDE A → reports to → Demo PM → leads → Education Ontology".
 * A relationship walked against its direction reads with its inverse label; symmetric types have one label.
 */
export function pathSentence(p: GraphPath, nodes: Map<string, { display_name: string }>, edges: Map<string, NeighbourhoodEdge>): string {
  const name = (id: string) => nodes.get(id)?.display_name ?? "an entity"
  const words = [name(p.node_ids[0])]
  p.relationship_ids.forEach((relId, i) => {
    const from = p.node_ids[i]
    const edge = edges.get(relId)
    const label = !edge ? "is connected to" : edge.is_symmetric || edge.source_id === from ? edge.label : edge.inverse_label
    words.push(label, name(p.node_ids[i + 1]))
  })
  return words.join(" → ")
}

/** Canvas overlay ids for one path: node, edge, node, … (only the path's own relationships light up). */
export function pathElementIds(p: GraphPath): string[] {
  return p.node_ids.flatMap((id, i) => (i < p.relationship_ids.length ? [id, p.relationship_ids[i]] : [id]))
}

/** The path elements as a view part: offered first, so the visible-node cap never hides a path node. */
export function pathPart(data: GraphPaths | undefined): ViewPart {
  return {
    data: data && { focus_id: data.from_id, nodes: data.nodes, edges: data.edges, truncated: false, total_nodes: data.nodes.length },
    mode: "all",
  }
}

export const NOT_FOUND_COPY = "One of these entities doesn't exist, or it isn't available to you."

/**
 * Copy for an empty result. Unknown is not zero: a search that was cut short never reads as
 * "not connected" (plan M1.5 Review Focus 1).
 */
export function emptyPathsCopy(data: Pick<GraphPaths, "max_length" | "truncated">): string {
  return data.truncated ? "No connection found within the search limits. The search hit its limits, so a connection may still exist." : `No connection found within ${data.max_length} steps.`
}

/** The caveat for a cut-short result that still found paths: others within the length may be unlisted. */
export const TRUNCATED_PATHS_COPY = "The search hit its limits, so other connections may exist."

/** Live-region text for a loaded result, e.g. "3 paths between A and B. The shortest has 2 steps." */
export function pathsAnnouncement(data: GraphPaths, fromName: string, toName: string): string {
  if (data.paths.length === 0) return emptyPathsCopy(data)
  const count = data.paths.length
  const steps = data.paths[0].relationship_ids.length
  const text = `${count} ${count === 1 ? "path" : "paths"} between ${fromName} and ${toName}. The shortest has ${steps} ${steps === 1 ? "step" : "steps"}.`
  return data.truncated ? `${text} ${TRUNCATED_PATHS_COPY}` : text
}
