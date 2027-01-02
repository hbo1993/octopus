import { workspaceKeys } from "@/features/workspaces/api"

/** Server cap on visible nodes for one neighbourhood request (UI_DESIGN §3b). */
export const NODE_LIMIT = 300


/** Under ["w", workspaceId, ...] so switching workspaces drops them. Dependency-free for invalidation. */
export const graphKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "graph"] as const,
  neighbourhood: (workspaceId: string, focus: string, depth: 1 | 2, opportunityId?: string, medpiccOverview?: boolean, showAll?: number) =>
    [...graphKeys.all(workspaceId), "neighbourhood", { focus, depth, limit: NODE_LIMIT, opportunityId, medpiccOverview, showAll }] as const,
  edges: (workspaceId: string, ids: string[]) => [...graphKeys.all(workspaceId), "edges", ids] as const,
  events: (workspaceId: string, nodeId: string) => [...graphKeys.all(workspaceId), "events", nodeId] as const,
  /** Every event list of the workspace (a prefix of the per-record keys); the workspace-wide list sits under it. */
  allEvents: (workspaceId: string) => [...graphKeys.all(workspaceId), "events"] as const,
}
