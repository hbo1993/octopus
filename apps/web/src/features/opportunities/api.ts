import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { ontologyKeys } from "@/features/ontology/api"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"

type Schemas = components["schemas"]
export type OpportunityCreate = Schemas["OpportunityCreateIn"]
export type OpportunityDetails = Schemas["OpportunityDetails"]
export type OpportunityUpdate = Schemas["OpportunityUpdateIn"]

const detailPath = "/api/v1/workspaces/{workspace_id}/opportunities/{opportunity_id}"
export const opportunityKey = (workspaceId: string, id: string) => [...workspaceKeys.all(workspaceId), "opportunity", id] as const

export function useOpportunity(workspaceId: string, id: string) {
  return useQuery({
    queryKey: opportunityKey(workspaceId, id),
    queryFn: () => unwrap(api.GET(detailPath, { params: { path: { workspace_id: workspaceId, opportunity_id: id } } })),
  })
}

export function useSaveOpportunity(workspaceId: string) {
  const cache = useQueryClient()
  return useMutation({
    mutationFn: (request: { body: OpportunityCreate } | { id: string; body: OpportunityUpdate }) =>
      "id" in request
        ? unwrap(api.PATCH(detailPath, { params: { path: { workspace_id: workspaceId, opportunity_id: request.id } }, body: request.body }))
        : unwrap(api.POST("/api/v1/workspaces/{workspace_id}/opportunities", { params: { path: { workspace_id: workspaceId } }, body: request.body })),
    onSuccess: (saved) => {
      cache.setQueryData(opportunityKey(workspaceId, saved.id), saved)
      void cache.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
      void cache.invalidateQueries({ queryKey: ontologyKeys.nodeTypes(workspaceId) })
      void cache.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
      void cache.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
      void cache.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "medpicc", saved.id] })
      void cache.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
    },
  })
}
