import { workspaceKeys } from "@/features/workspaces/api"

/** Under ["w", workspaceId, ...] so switching workspaces drops them. Dependency-free for invalidation. */
export const relationshipKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "node-relationships"] as const,
  forNode: (workspaceId: string, nodeId: string) => [...relationshipKeys.all(workspaceId), nodeId] as const,
  list: (workspaceId: string, nodeId: string, includeArchived: boolean, asOf: string | null = null) =>
    [...relationshipKeys.forNode(workspaceId, nodeId), { includeArchived, asOf }] as const,
  /** One relationship by id ("detail" never collides with a node id). */
  details: (workspaceId: string) => [...relationshipKeys.all(workspaceId), "detail"] as const,
  detail: (workspaceId: string, relationshipId: string) => [...relationshipKeys.details(workspaceId), relationshipId] as const,
}
