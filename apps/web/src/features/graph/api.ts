import { keepPreviousData, useQueries, useQuery, type QueryClient, type UseQueryOptions } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { ApiError, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { entityKeys } from "@/features/entities/api"

import { edgesAmong, historicalNeighbourhood } from "./historical"
import { graphKeys, NODE_LIMIT } from "./keys"

export type Neighbourhood = components["schemas"]["Neighbourhood"]
export type NeighbourhoodNode = components["schemas"]["NeighbourhoodNode"]
export type NeighbourhoodEdge = components["schemas"]["NeighbourhoodEdge"]
export type GraphEdges = components["schemas"]["GraphEdges"]
export type GraphPaths = components["schemas"]["GraphPaths"]
export type GraphPath = components["schemas"]["GraphPath"]

export { graphKeys, NODE_LIMIT } from "./keys"

export type ReplaySnapshot = components["schemas"]["ReplaySnapshot"]

/**
 * The whole graph as it was at `at` (Time travel). One request per timestamp, shared by the neighbourhood,
 * expansions, edges, search and inspector of the main graph; a past snapshot rarely changes, so it stays fresh.
 */
export function snapshotQuery(workspaceId: string, at: string) {
  return {
    queryKey: [...graphKeys.all(workspaceId), "replay", "snapshot", at] as const,
    queryFn: ({ signal }: { signal?: AbortSignal }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/graph/replay/snapshot", {
      params: { path: { workspace_id: workspaceId }, query: { at } },
      signal,
    })),
    staleTime: 60_000,
  }
}

export function useSnapshot(workspaceId: string, at: string | undefined) {
  return useQuery({ ...snapshotQuery(workspaceId, at ?? ""), enabled: !!at, placeholderData: keepPreviousData })
}

function neighbourhoodQuery(workspaceId: string, focus: string, depth: 1 | 2, opportunityId?: string, medpiccOverview?: boolean, showAll?: number, asOf?: string) {
  if (asOf) {
    // Time travel: the same neighbourhood, computed from the snapshot at `asOf` (never from live data).
    // Previous results stay on screen while the next step loads, so the canvas never blanks while scrubbing.
    return {
      queryKey: [...graphKeys.neighbourhood(workspaceId, focus, depth, undefined, undefined, showAll), { asOf }],
      queryFn: ({ client }: { client: QueryClient }) => client.fetchQuery(snapshotQuery(workspaceId, asOf))
        .then((snapshot) => historicalNeighbourhood(snapshot, focus, depth, showAll ?? NODE_LIMIT, Boolean(showAll))),
      staleTime: 60_000,
      placeholderData: keepPreviousData,
      retry: (count: number, error: unknown) => !isApiError(error) && count < 1,
    }
  }
  return {
    queryKey: graphKeys.neighbourhood(workspaceId, focus, depth, opportunityId, medpiccOverview, showAll),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/graph/neighbourhood", {
          params: { path: { workspace_id: workspaceId }, query: { focus, depth, limit: showAll ?? NODE_LIMIT, opportunity_id: opportunityId, medpicc_overview: medpiccOverview, show_all: showAll ? true : undefined } },
        }),
      ),
    staleTime: 15_000,
    retry: (count: number, error: unknown) => !isApiError(error) && count < 1,
  }
}

export function useNeighbourhood(workspaceId: string, focus: string, depth: 1 | 2, opportunityId?: string, medpiccOverview?: boolean, showAll?: number, asOf?: string) {
  return useQuery<Neighbourhood>(neighbourhoodQuery(workspaceId, focus, depth, opportunityId, medpiccOverview, showAll, asOf))
}

/** Depth-1 neighbourhoods of expanded nodes, merged into the view by the page. */
export function useExpansions(workspaceId: string, nodeIds: string[], asOf?: string) {
  return useQueries({ queries: nodeIds.map((id) => neighbourhoodQuery(workspaceId, id, 1, undefined, undefined, undefined, asOf) as UseQueryOptions<Neighbourhood>) })
}

/**
 * Active relationships among every node in view. Neighbourhood responses only carry edges among
 * their own nodes, so links between nodes that arrived from different responses (focus vs. an
 * expansion) come from here. `ids` must be sorted so the key is stable; at most NODE_LIMIT.
 */
export function useGraphEdges(workspaceId: string, ids: string[], asOf?: string) {
  return useQuery<GraphEdges>({
    queryKey: asOf ? [...graphKeys.edges(workspaceId, ids), { asOf }] : graphKeys.edges(workspaceId, ids),
    queryFn: ({ client }) => asOf
      ? client.fetchQuery(snapshotQuery(workspaceId, asOf)).then((snapshot) => ({ edges: edgesAmong(snapshot, new Set(ids)) }) as GraphEdges)
      : unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/graph/edges", {
          params: { path: { workspace_id: workspaceId }, query: { ids: ids.join(",") } },
        }),
      ),
    enabled: ids.length > 0 && ids.length <= NODE_LIMIT,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: (count: number, error: unknown) => !isApiError(error) && count < 1,
  })
}

export type GraphLoadError = "not_found" | "node_archived" | "unknown_relationship_type" | "traversal_timeout" | "other"

export function classifyGraphError(error: unknown): GraphLoadError {
  if (!(error instanceof ApiError)) return "other"
  if (error.type === "not_found") return "not_found"
  if (error.status === 503) return "traversal_timeout"
  const code = error.code ?? error.fieldErrors[0]?.code ?? null
  if (code === "node_archived") return "node_archived"
  if (code === "unknown_relationship_type") return "unknown_relationship_type"
  return "other"
}

/** Recently focused entity ids per workspace (ids only — no record content in browser storage). */
const RECENT_PREFIX = "octopus.graph.recent:"
const RECENT_MAX = 6

export const recentFocus = {
  get(workspaceId: string): string[] {
    try {
      const raw = window.sessionStorage.getItem(RECENT_PREFIX + workspaceId)
      const parsed: unknown = raw ? JSON.parse(raw) : []
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string").slice(0, RECENT_MAX) : []
    } catch {
      return []
    }
  },
  push(workspaceId: string, nodeId: string) {
    try {
      const next = [nodeId, ...recentFocus.get(workspaceId).filter((id) => id !== nodeId)].slice(0, RECENT_MAX)
      window.sessionStorage.setItem(RECENT_PREFIX + workspaceId, JSON.stringify(next))
    } catch {
      /* storage unavailable */
    }
  },
  clearOthers(workspaceId: string) {
    try {
      const store = window.sessionStorage
      const stale: string[] = []
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (key?.startsWith(RECENT_PREFIX) && key !== RECENT_PREFIX + workspaceId) stale.push(key)
      }
      for (const key of stale) store.removeItem(key)
    } catch {
      /* storage unavailable */
    }
  },
}

/** Resolve recent ids to current names via the API; ids that are gone or foreign simply drop out. */
export function useRecentFocusNodes(workspaceId: string, ids: string[]) {
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: entityKeys.detail(workspaceId, id),
      queryFn: () =>
        unwrap(
          api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}", {
            params: { path: { workspace_id: workspaceId, node_id: id } },
          }),
        ),
      staleTime: 15_000,
      retry: false,
    })),
  })
}

export type LinkedEvents = components["schemas"]["LinkedEvents"]

/** Every event of the workspace (up to 500): upcoming plans first, then the latest. */
export function useWorkspaceEvents(workspaceId: string) {
  return useQuery({
    queryKey: [...graphKeys.allEvents(workspaceId), "*workspace"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/events", { params: { path: { workspace_id: workspaceId } } })),
  })
}

/** The latest events linked to a node: upcoming planned ones first, at most 5. */
/** Events linked to a record: the first 5, or all of them (up to 500) with `all`. */
export function useLinkedEvents(workspaceId: string, nodeId: string, { all = false }: { all?: boolean } = {}) {
  return useQuery({
    // The full list sits under the short list's key, so invalidating one refreshes both.
    queryKey: all ? [...graphKeys.events(workspaceId, nodeId), "all"] : graphKeys.events(workspaceId, nodeId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/events", {
          params: { path: { workspace_id: workspaceId, node_id: nodeId }, ...(all ? { query: { all: true } } : {}) },
        }),
      ),
  })
}
