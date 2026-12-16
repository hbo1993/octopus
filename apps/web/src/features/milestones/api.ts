import { useQuery } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { workspaceKeys } from "@/features/workspaces/api"

/** Under the graph keys, so any node or relationship write (which invalidates them) refreshes it. */
export const milestoneKeys = {
  list: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "graph", "milestones"] as const,
}

export function useMilestones(workspaceId: string) {
  return useQuery({
    queryKey: milestoneKeys.list(workspaceId),
    queryFn: () =>
      unwrap(api.GET("/api/v1/workspaces/{workspace_id}/milestones", { params: { path: { workspace_id: workspaceId } } })),
  })
}
