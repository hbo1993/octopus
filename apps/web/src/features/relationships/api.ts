import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { ifMatch } from "@/features/ontology/api"
import { workspaceKeys } from "@/features/workspaces/api"

export type NodeRelationship = components["schemas"]["NodeRelationshipOut"]
export type Relationship = components["schemas"]["RelationshipOut"]
export interface RelationshipCreate {
  relationship_type_key: string
  source_id: string
  target_id: string
}

/** Under ["w", workspaceId, ...] so switching workspaces drops them. */
export const relationshipKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "node-relationships"] as const,
  forNode: (workspaceId: string, nodeId: string) => [...relationshipKeys.all(workspaceId), nodeId] as const,
  list: (workspaceId: string, nodeId: string, includeArchived: boolean) =>
    [...relationshipKeys.forNode(workspaceId, nodeId), { includeArchived }] as const,
}

export function useNodeRelationships(workspaceId: string, nodeId: string, includeArchived = false) {
  return useQuery({
    queryKey: relationshipKeys.list(workspaceId, nodeId, includeArchived),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/relationships", {
          params: {
            path: { workspace_id: workspaceId, node_id: nodeId },
            query: { include_archived: includeArchived },
          },
        }),
      ),
    staleTime: 15_000,
    retry: (count, error) => !isApiError(error) && count < 1,
  })
}

/** A relationship change affects both endpoints' lists. */
function useAfterWrite(workspaceId: string) {
  const queryClient = useQueryClient()
  return (nodeIds: string[]) => {
    for (const id of new Set(nodeIds)) {
      void queryClient.invalidateQueries({ queryKey: relationshipKeys.forNode(workspaceId, id) })
    }
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
  }
}

export function useCreateRelationship(workspaceId: string) {
  const after = useAfterWrite(workspaceId)
  return useMutation({
    mutationFn: (body: RelationshipCreate) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/relationships", { params: { path: { workspace_id: workspaceId } }, body })),
    onSuccess: (_rel, body) => after([body.source_id, body.target_id]),
  })
}

export function useSetRelationshipArchived(workspaceId: string) {
  const after = useAfterWrite(workspaceId)
  return useMutation({
    mutationFn: ({ relationship, archive }: { relationship: { id: string; version: number }; archive: boolean; nodeIds: string[] }) => {
      const params = { path: { workspace_id: workspaceId, relationship_id: relationship.id } }
      const headers = ifMatch(relationship.version)
      return unwrap(
        archive
          ? api.POST("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/archive", { params, headers })
          : api.POST("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/restore", { params, headers }),
      )
    },
    onSettled: (_data, _error, vars) => after(vars.nodeIds),
  })
}

const CODE_COPY: Record<string, string> = {
  endpoint_not_allowed: "This relationship type doesn't allow these two kinds of entity.",
  self_loop_not_allowed: "An entity can't be connected to itself with this relationship type.",
  node_archived: "One of these entities is archived. Restore it first.",
  relationship_type_archived: "This relationship type has been archived.",
  duplicate_relationship: "These entities are already connected this way.",
}

/** Inline message for a relationship 422, keyed by the server's machine-readable code. */
export function relationshipErrorCopy(error: unknown): string | null {
  if (!isApiError(error, "validation_failed")) return null
  const code = error.code ?? error.fieldErrors[0]?.code ?? null
  return (code && CODE_COPY[code]) || null
}

export function relationshipErrorCode(error: unknown): string | null {
  return isApiError(error, "validation_failed") ? (error.code ?? error.fieldErrors[0]?.code ?? null) : null
}

export function graphHref(workspaceId: string, focusId: string) {
  return `/w/${workspaceId}/graph?focus=${focusId}`
}
