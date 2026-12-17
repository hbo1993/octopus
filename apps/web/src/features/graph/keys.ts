import { workspaceKeys } from "@/features/workspaces/api"

/** Server cap on visible nodes for one neighbourhood request (UI_DESIGN §3b). */
export const NODE_LIMIT = 300

/** The path view always asks for up to 3 shortest paths of length ≤ 4 (plan M1.5 decision 7). */
export const PATH_MAX_LENGTH = 4
export const PATH_LIMIT = 3

/** Under ["w", workspaceId, ...] so switching workspaces drops them. Dependency-free for invalidation. */
export const graphKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "graph"] as const,
  neighbourhood: (workspaceId: string, focus: string, depth: 1 | 2, opportunityId?: string, medpiccOverview?: boolean, showAll?: boolean) =>
    [...graphKeys.all(workspaceId), "neighbourhood", { focus, depth, limit: NODE_LIMIT, opportunityId, medpiccOverview, showAll }] as const,
  edges: (workspaceId: string, ids: string[]) => [...graphKeys.all(workspaceId), "edges", ids] as const,
  events: (workspaceId: string, nodeId: string) => [...graphKeys.all(workspaceId), "events", nodeId] as const,
  paths: (workspaceId: string, from: string, to: string, asOf?: string) =>
    [...graphKeys.all(workspaceId), "paths", { from, to, asOf, max_length: PATH_MAX_LENGTH, limit: PATH_LIMIT }] as const,
}
