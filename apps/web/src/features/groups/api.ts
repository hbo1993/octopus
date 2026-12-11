import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { ifMatch } from "@/features/ontology/api"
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


export function useUpdateGroup(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ group, body }: { group: GroupDefinition; body: GroupInput }) =>
      unwrap(api.PATCH("/api/v1/workspaces/{workspace_id}/groups/{group_id}", {
        params: { path: { workspace_id: workspaceId, group_id: group.id } },
        headers: ifMatch(group.version),
        body,
      })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: groupsKey(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    },
  })
}
