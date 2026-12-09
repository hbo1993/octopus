import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type {
  NodeType, NodeTypeCreate, NodeTypeUpdate,
  PropertyDefCreate,
  PropertyDefUpdate,
  RelationshipType,
  RelationshipTypeCreate,
  RelationshipTypeUpdate,
} from "@/api/types"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"

/**
 * Cache keys live under the workspace root `["w", id, ...]` so switching workspaces drops them.
 * The default (active-only) list uses exactly `[..., "node-types"]` so other features can read it.
 */
export const ontologyKeys = {
  nodeTypes: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "node-types"] as const,
  relationshipTypes: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "relationship-types"] as const,
  relationshipTypesWithArchived: (workspaceId: string) =>
    [...ontologyKeys.relationshipTypes(workspaceId), "with-archived"] as const,
  nodeTypesWithArchived: (workspaceId: string) => [...ontologyKeys.nodeTypes(workspaceId), "with-archived"] as const,
}

/** Optimistic concurrency header: the server expects the quoted version. */
export function ifMatch(version: number) {
  return { "If-Match": `"${version}"` }
}

export function nodeTypesQueryOptions(workspaceId: string, includeArchived = false) {
  return queryOptions({
    queryKey: includeArchived ? ontologyKeys.nodeTypesWithArchived(workspaceId) : ontologyKeys.nodeTypes(workspaceId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/node-types", {
          params: { path: { workspace_id: workspaceId }, query: includeArchived ? { include_archived: true } : {} },
        }),
      ),
    staleTime: 15_000,
  })
}

export function useNodeTypes(workspaceId: string, options: { includeArchived?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    ...nodeTypesQueryOptions(workspaceId, options.includeArchived ?? false),
    enabled: options.enabled ?? true,
  })
}

function useInvalidateOntology(workspaceId: string) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.nodeTypes(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.relationshipTypes(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
    // Type labels, colours and archive state show in relationship lists and graph views.
    void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
  }
}

export function useCreateNodeType(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: (body: NodeTypeCreate) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/node-types", { params: { path: { workspace_id: workspaceId } }, body })),
    onSuccess: invalidate,
  })
}

export function useUpdateNodeType(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ nodeType, body }: { nodeType: NodeType; body: NodeTypeUpdate }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeType.id } },
          headers: ifMatch(nodeType.version),
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useSetNodeTypeArchived(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ nodeType, archive }: { nodeType: NodeType; archive: boolean }) => {
      const params = { path: { workspace_id: workspaceId, node_type_id: nodeType.id } }
      const headers = ifMatch(nodeType.version)
      return unwrap(
        archive
          ? api.POST("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/archive", { params, headers })
          : api.POST("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/restore", { params, headers }),
      )
    },
    onSettled: invalidate,
  })
}

export function useAddPropertyDef(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ nodeTypeId, body }: { nodeTypeId: string; body: PropertyDefCreate }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/properties", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId } },
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useUpdatePropertyDef(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({
      nodeTypeId,
      property,
      body,
    }: {
      nodeTypeId: string
      property: { id: string; version: number }
      body: PropertyDefUpdate
    }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/properties/{property_id}", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId, property_id: property.id } },
          headers: ifMatch(property.version),
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function relationshipTypesQueryOptions(workspaceId: string, includeArchived = false) {
  return queryOptions({
    queryKey: includeArchived
      ? ontologyKeys.relationshipTypesWithArchived(workspaceId)
      : ontologyKeys.relationshipTypes(workspaceId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/relationship-types", {
          params: { path: { workspace_id: workspaceId }, query: includeArchived ? { include_archived: true } : {} },
        }),
      ),
    staleTime: 15_000,
  })
}

/** Relationship types of the workspace (active only by default); reused by relationship editing UIs. */
export function useRelationshipTypes(
  workspaceId: string,
  options: { includeArchived?: boolean; enabled?: boolean } = {},
) {
  return useQuery({
    ...relationshipTypesQueryOptions(workspaceId, options.includeArchived ?? false),
    enabled: options.enabled ?? true,
  })
}

export function useCreateRelationshipType(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: (body: RelationshipTypeCreate) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/relationship-types", {
          params: { path: { workspace_id: workspaceId } },
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useUpdateRelationshipType(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ relationshipType, body }: { relationshipType: RelationshipType; body: RelationshipTypeUpdate }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/relationship-types/{relationship_type_id}", {
          params: { path: { workspace_id: workspaceId, relationship_type_id: relationshipType.id } },
          headers: ifMatch(relationshipType.version),
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useSetRelationshipTypeArchived(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ relationshipType, archive }: { relationshipType: RelationshipType; archive: boolean }) => {
      const params = { path: { workspace_id: workspaceId, relationship_type_id: relationshipType.id } }
      const headers = ifMatch(relationshipType.version)
      return unwrap(
        archive
          ? api.POST("/api/v1/workspaces/{workspace_id}/relationship-types/{relationship_type_id}/archive", { params, headers })
          : api.POST("/api/v1/workspaces/{workspace_id}/relationship-types/{relationship_type_id}/restore", { params, headers }),
      )
    },
    onSettled: invalidate,
  })
}
