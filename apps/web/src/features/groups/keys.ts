import { workspaceKeys } from "@/features/workspaces/api"

export const groupKeys = {
  /** Group values (GET /groups). */
  values: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "groups"] as const,
  /** Group categories with their values and node types (GET /group-categories). */
  categories: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "group-categories"] as const,
}
