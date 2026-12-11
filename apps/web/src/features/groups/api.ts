import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { workspaceKeys } from "@/features/workspaces/api"

export type GroupDefinition = components["schemas"]["GroupDefinitionOut"]
type GroupInput = components["schemas"]["GroupDefinitionIn"]

const groupsKey = (workspaceId: string) => [...workspaceKeys.all(workspaceId), "groups"] as const

export function useGroups(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: groupsKey(workspaceId),
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/groups", {
      params: { path: { workspace_id: workspaceId } },
    })),
    enabled,
  })
}

export function useCreateGroup(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: GroupInput) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/groups", {
      params: { path: { workspace_id: workspaceId } }, body,
    })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: groupsKey(workspaceId) }),
  })
}
