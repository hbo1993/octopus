import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { useInvalidateClaimOwners } from "@/features/claims/api"
import { workspaceKeys } from "@/features/workspaces/api"

type Schemas = components["schemas"]
export type ChangeItem = Schemas["ChangeItem"]
export type ChangeSet = Schemas["ChangeSetOut"]

const collection = "/api/v1/workspaces/{workspace_id}/change-sets"
const detail = "/api/v1/workspaces/{workspace_id}/change-sets/{change_set_id}"

function collectionKey(workspaceId: string) {
  return [...workspaceKeys.all(workspaceId), "change-sets"] as const
}

function paramsFor(workspaceId: string, changeSetId: string) {
  return { path: { workspace_id: workspaceId, change_set_id: changeSetId } }
}

export function useChangeSets(workspaceId: string) {
  return useQuery({
    queryKey: collectionKey(workspaceId),
    queryFn: () => unwrap(api.GET(collection, { params: { path: { workspace_id: workspaceId } } })),
  })
}

export function useChangeSet(workspaceId: string, changeSetId: string) {
  return useQuery({
    queryKey: [...collectionKey(workspaceId), changeSetId],
    queryFn: () => unwrap(api.GET(detail, { params: paramsFor(workspaceId, changeSetId) })),
  })
}

export function useChangeSetActions(workspaceId: string) {
  const queryClient = useQueryClient()
  const invalidateGraph = useInvalidateClaimOwners(workspaceId)
  const refresh = (changeSet: ChangeSet) => {
    queryClient.setQueryData([...collectionKey(workspaceId), changeSet.id], changeSet)
    void queryClient.invalidateQueries({ queryKey: collectionKey(workspaceId) })
  }
  const stage = useMutation({
    mutationFn: (body: Schemas["StageIn"]) =>
      unwrap(api.POST(collection, { params: { path: { workspace_id: workspaceId } }, body })),
    onSuccess: refresh,
  })
  const edit = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Schemas["EditIn"] }) =>
      unwrap(api.PATCH(detail, { params: paramsFor(workspaceId, id), body })),
    onSuccess: refresh,
  })
  const apply = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Schemas["ApplyIn"] }) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/change-sets/{change_set_id}/apply",
        { params: paramsFor(workspaceId, id), body })),
    onSuccess: (changeSet) => {
      refresh(changeSet)
      invalidateGraph()
    },
  })
  const undo = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Schemas["UndoIn"] }) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/change-sets/{change_set_id}/undo",
        { params: paramsFor(workspaceId, id), body })),
    onSuccess: (changeSet) => {
      refresh(changeSet)
      invalidateGraph()
    },
  })
  return { stage, edit, apply, undo }
}
