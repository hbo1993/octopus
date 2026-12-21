import type { components } from "@/api/schema"

type Snapshot = components["schemas"]["ReplaySnapshot"]
type Neighbourhood = components["schemas"]["Neighbourhood"]
type NeighbourhoodEdge = components["schemas"]["NeighbourhoodEdge"]

/**
 * The neighbourhood of `focus` within a historical snapshot, in the shape the live neighbourhood API returns,
 * so the main graph draws the past with its own code. Breadth-first over relationships in either direction.
 * `showAll` returns every node of the snapshot (up to `limit`). A focus that didn't exist yet gives no nodes.
 */
export function historicalNeighbourhood(snapshot: Snapshot, focus: string, depth: 1 | 2, limit: number, showAll = false): Neighbourhood {
  const byId = new Map(snapshot.nodes.map((node) => [node.id, node]))
  const adjacency = new Map<string, string[]>()
  for (const edge of snapshot.edges) {
    adjacency.set(edge.source_id, [...(adjacency.get(edge.source_id) ?? []), edge.target_id])
    adjacency.set(edge.target_id, [...(adjacency.get(edge.target_id) ?? []), edge.source_id])
  }
  const distance = new Map<string, number>()
  if (showAll) {
    for (const node of snapshot.nodes) distance.set(node.id, 0)
  } else if (byId.has(focus)) {
    distance.set(focus, 0)
    let frontier = [focus]
    for (let level = 1; level <= depth; level++) {
      const next: string[] = []
      for (const id of frontier) {
        for (const other of adjacency.get(id) ?? []) {
          if (distance.has(other) || !byId.has(other)) continue
          distance.set(other, level)
          next.push(other)
        }
      }
      frontier = next
    }
  }
  const ids = [...distance.keys()].slice(0, limit)
  const kept = new Set(ids)
  const nodes = ids.map((id) => ({
    ...byId.get(id)!,
    depth: distance.get(id)!,
    neighbour_count: adjacency.get(id)?.length ?? 0,
    expandable: (adjacency.get(id) ?? []).some((other) => !kept.has(other)),
  }))
  return {
    focus_id: focus,
    nodes,
    edges: edgesAmong(snapshot, kept),
    total_nodes: distance.size,
    truncated: snapshot.truncated || distance.size > ids.length,
  }
}

/** Relationships of the snapshot whose two ends are both in `ids`. */
export function edgesAmong(snapshot: Snapshot, ids: ReadonlySet<string>): NeighbourhoodEdge[] {
  return snapshot.edges.filter((edge) => ids.has(edge.source_id) && ids.has(edge.target_id))
}
