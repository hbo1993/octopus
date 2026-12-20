import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { ifMatch } from "@/features/ontology/api"
import { graphKeys } from "@/features/graph/keys"
import { workspaceKeys } from "@/features/workspaces/api"

import { relationshipKeys } from "./keys"
import type { Validity } from "./validity"

export type NodeRelationship = components["schemas"]["NodeRelationshipOut"]
export type Relationship = components["schemas"]["RelationshipOut"]
export interface RelationshipCreate {
  relationship_type_key: string
  source_id: string
  target_id: string
  /** Omitted = unknown start, open end (the server's default). */
  validity?: Validity
  /** Only for types with context types. */
  context_node_id?: string
}
/** Only the fields being corrected; `context_node_id: null` clears the context. */
export interface RelationshipPatch {
  validity?: Validity
  context_node_id?: string | null
}

export { relationshipKeys } from "./keys"

/** The node's relationships; with `asOf` (YYYY-MM-DD) only those valid that day, each with `as_of_certainty`. */
export function useNodeRelationships(workspaceId: string, nodeId: string, includeArchived = false, asOf?: string) {
  const day = asOf || null
  return useQuery({
    queryKey: relationshipKeys.list(workspaceId, nodeId, includeArchived, day),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/relationships", {
          params: {
            path: { workspace_id: workspaceId, node_id: nodeId },
            query: { include_archived: includeArchived, ...(day ? { as_of: day } : {}) },
          },
        }),
      ),
    staleTime: 15_000,
    retry: (count, error) => !isApiError(error) && count < 1,
  })
}

function relationshipQuery(workspaceId: string, relationshipId: string) {
  return queryOptions({
    queryKey: relationshipKeys.detail(workspaceId, relationshipId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}", {
          params: { path: { workspace_id: workspaceId, relationship_id: relationshipId } },
        }),
      ),
    staleTime: 15_000,
    retry: (count, error) => !isApiError(error) && count < 1,
  })
}

/** One relationship (GET …/relationships/{id}), e.g. for the graph's relationship inspector. Members read; 404 when missing or foreign. */
export function useRelationship(workspaceId: string, relationshipId: string, options: { enabled?: boolean } = {}) {
  return useQuery({ ...relationshipQuery(workspaceId, relationshipId), ...options })
}

export function useRelationshipsById(workspaceId: string, ids: string[]) {
  return useQueries({
    queries: ids.map((id) => relationshipQuery(workspaceId, id)),
    combine: (results) => ({
      pending: results.some((result) => result.isPending),
      data: results.flatMap(({ data, isError }) => data && !isError ? [data] : []),
    }),
  })
}

/** A relationship change affects both endpoints' lists, the relationship itself and every graph view. */
function useAfterWrite(workspaceId: string) {
  const queryClient = useQueryClient()
  return (nodeIds: string[]) => {
    for (const id of new Set(nodeIds)) {
      void queryClient.invalidateQueries({ queryKey: relationshipKeys.forNode(workspaceId, id) })
    }
    void queryClient.invalidateQueries({ queryKey: relationshipKeys.details(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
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

/** "It stopped being true": a dated end set in place (never a delete). Every list and graph view is refreshed. */
export function useEndRelationship(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ relationship, validTo }: { relationship: { id: string; version: number }; validTo: { date: string; precision: string } }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/end", {
          params: { path: { workspace_id: workspaceId, relationship_id: relationship.id } },
          headers: ifMatch(relationship.version),
          body: { valid_to: validTo as { date: string; precision: "day" | "month" | "quarter" | "year" } },
        }),
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
    },
  })
}

/** Correct validity and/or context in place (sends only the given fields, with If-Match). */
export function useUpdateRelationship(workspaceId: string) {
  const after = useAfterWrite(workspaceId)
  return useMutation({
    mutationFn: ({ relationship, patch }: { relationship: { id: string; version: number }; patch: RelationshipPatch; nodeIds: string[] }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}", {
          params: { path: { workspace_id: workspaceId, relationship_id: relationship.id } },
          headers: ifMatch(relationship.version),
          body: patch,
        }),
      ),
    onSettled: (_data, _error, vars) => after(vars.nodeIds),
  })
}

/** Error correction: the relationship was never true. Permanent; the user has confirmed. */
export function useDeleteRelationship(workspaceId: string) {
  const after = useAfterWrite(workspaceId)
  return useMutation({
    mutationFn: ({ relationship }: { relationship: { id: string; version: number }; nodeIds: string[] }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/relationships/{relationship_id}/delete", {
          params: { path: { workspace_id: workspaceId, relationship_id: relationship.id } },
          headers: ifMatch(relationship.version),
          body: { confirm: true },
        }),
      ),
    onSettled: (_data, _error, vars) => after(vars.nodeIds),
  })
}

const CODE_COPY: Record<string, string> = {
  endpoint_not_allowed: "This relationship type doesn't allow these two kinds of entity.",
  self_loop_not_allowed: "An entity can't be connected to itself with this relationship type.",
  node_archived: "One of these entities is archived. Restore it first.",
  relationship_type_archived: "This relationship type has been archived.",
  duplicate_relationship: "These entities are already connected this way for an overlapping period.",
  cardinality_violation: "This relationship type allows no more relationships like this for that period or context.",
  context_not_allowed: "This relationship type doesn't take that entity as its context.",
  relationship_archived: "This relationship is archived. Restore it first.",
  relationship_already_ended: "This relationship already has an end date.",
  range_order: "A relationship can't end before it started.",
  invalid_date: "Enter a valid date for the chosen precision.",
}

/** Inline message for a relationship 422, keyed by the server's machine-readable code. */
const SERVER_MESSAGE_CODES = new Set(["events_not_allowed", "milestones_not_allowed"])

export function relationshipErrorCopy(error: unknown): string | null {
  if (!isApiError(error, "validation_failed")) return null
  const code = error.code ?? error.fieldErrors[0]?.code ?? null
  // The server's message names the limit and its scope ("At most 1 … per source (per context node)").
  if (code === "cardinality_violation" && error.detail) return error.detail
  // These name the record type and the Can have switch to turn on: show the server's sentence.
  if (code && SERVER_MESSAGE_CODES.has(code) && error.detail) return error.detail
  return (code && CODE_COPY[code]) || null
}

/**
 * Where a rule violation's conflicting relationship can be seen: the entity page (of the endpoint the rule counts
 * on) with the row's anchor. `null` for other errors.
 */
export function conflictLink(
  error: unknown,
  endpoints: { fromId: string; sourceId: string; targetId: string },
): { nodeId: string; hash: string; label: string } | null {
  if (!isApiError(error, "validation_failed") || error.conflictingIds.length === 0) return null
  const hash = `relationship-${error.conflictingIds[0]}`
  // A duplicate joins the same two entities, so it is listed on the page the user started from.
  if (error.code === "duplicate_relationship") return { nodeId: endpoints.fromId, hash, label: "View the existing relationship" }
  if (error.code === "cardinality_violation") {
    return { nodeId: error.side === "target" ? endpoints.targetId : endpoints.sourceId, hash, label: "View the conflicting relationship" }
  }
  return null
}

export function relationshipErrorCode(error: unknown): string | null {
  return isApiError(error, "validation_failed") ? (error.code ?? error.fieldErrors[0]?.code ?? null) : null
}
