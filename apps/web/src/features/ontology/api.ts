import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { isApiError } from "@/api/problem"
import type {
  NodeType, NodeTypeCreate, NodeTypeUpdate,
  ParticipantDefCreate,
  ParticipantDefUpdate,
  PropertyDefCreate,
  PropertyDefUpdate,
  RelationshipType,
  RelationshipTypeCreate,
  RelationshipTypeUpdate,
} from "@/api/types"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { groupKeys } from "@/features/groups/keys"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"

import type { ConstraintErrors } from "./constraints"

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
    // Power & interest lists the types that have it; category type lists name node types.
    void queryClient.invalidateQueries({ queryKey: groupKeys.categories(workspaceId) })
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

export function useAddParticipantDef(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ nodeTypeId, body }: { nodeTypeId: string; body: ParticipantDefCreate }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/participants", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId } },
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useUpdateParticipantDef(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({
      nodeTypeId,
      participant,
      body,
    }: {
      nodeTypeId: string
      participant: { id: string; version: number }
      body: ParticipantDefUpdate
    }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/participants/{participant_id}", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId, participant_id: participant.id } },
          headers: ifMatch(participant.version),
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

export const TIGHTENING_MESSAGE = "Narrowing this rule needs a migration (not available yet)."
const CONTEXT_IN_USE_TAIL = "so it can't be turned off. Context types can't be removed yet."

/**
 * `context_type_in_use`: names the blocking relationship types when known (archived ones
 * included, since they also count), otherwise their number. No dead-end advice: context types are
 * add-only until M1.9 migrations exist.
 */
export function contextInUseMessage(blocking: string[] | number): string {
  if (typeof blocking === "number") {
    if (blocking <= 0) return `Relationship types use this as a context type, ${CONTEXT_IN_USE_TAIL}`
    return `${blocking} relationship type${blocking === 1 ? "" : "s"} use${blocking === 1 ? "s" : ""} this as a context type, ${CONTEXT_IN_USE_TAIL}`
  }
  const list =
    blocking.length <= 1 ? blocking.join("") : `${blocking.slice(0, -1).join(", ")} and ${blocking[blocking.length - 1]}`
  return `Used as a context type by ${list}, ${CONTEXT_IN_USE_TAIL}`
}
export const CONTEXT_NOT_CAPABLE_MESSAGE = "Only context-capable node types can be context types."

/** Rule fields of node and relationship types (M1.4); context type lists share one key. */
export type RuleField =
  | "is_context_capable"
  | "is_association"
  | "context_types"
  | "max_per_source"
  | "max_per_target"
  | "cardinality_scope"
  | "duplicate_policy"

const RULE_FIELDS: Record<string, RuleField> = {
  is_context_capable: "is_context_capable",
  is_association: "is_association",
  context_type_ids: "context_types",
  add_context_type_ids: "context_types",
  max_per_source: "max_per_source",
  max_per_target: "max_per_target",
  cardinality_scope: "cardinality_scope",
  duplicate_policy: "duplicate_policy",
}

/** Fixed client copy for known rule codes; other codes show the server's located message. */
export const ASSOCIATION_HAS_PARTICIPANTS_MESSAGE =
  "This type has participant roles, so it stays an association. Roles can't be removed yet."

const RULE_COPY: Record<string, string> = {
  tightening_requires_migration: TIGHTENING_MESSAGE,
  context_type_not_capable: CONTEXT_NOT_CAPABLE_MESSAGE,
  association_has_participants: ASSOCIATION_HAS_PARTICIPANTS_MESSAGE,
}

/** Field-level messages from an ontology write error, keyed by the form field they belong to. */
export interface OntologyFieldErrors {
  constraints: ConstraintErrors
  default_value?: string
  icon?: string
  /** M1.4 rule fields (flags, context types, cardinality, scope, duplicate policy). */
  rules: Partial<Record<RuleField, string>>
}

const CONSTRAINT_NAMES = new Set(["max_length", "min", "max", "step", "currencies", "precisions"])

/**
 * Map a 422 `loc` (["body", field, ...]) onto dialog fields. The per-field `msg` is preferred; the
 * server `detail` (fixed copy, never submitted values) is the fallback.
 */
export function ontologyFieldErrors(error: unknown): OntologyFieldErrors {
  const out: OntologyFieldErrors = { constraints: {}, rules: {} }
  if (!isApiError(error, "validation_failed")) return out
  for (const fe of error.fieldErrors) {
    const loc = fe.loc[0] === "body" ? fe.loc.slice(1) : fe.loc
    const message = fe.msg || error.detail || "This value isn't valid."
    if (loc[0] === "constraints") {
      const name = typeof loc[1] === "string" && CONSTRAINT_NAMES.has(loc[1]) ? (loc[1] as keyof ConstraintErrors) : "_"
      out.constraints[name] ??= message
    } else if (loc[0] === "default_value") out.default_value ??= message
    else if (loc[0] === "icon") out.icon ??= message
    else if (typeof loc[0] === "string" && loc[0] in RULE_FIELDS)
      out.rules[RULE_FIELDS[loc[0]]] ??=
        fe.code === "context_type_in_use" ? contextInUseMessage(error.conflictingIds.length) : (RULE_COPY[fe.code] ?? message)
  }
  return out
}

/** True when any message of `errors` is shown on a field. */
export function hasFieldErrors(errors: OntologyFieldErrors): boolean {
  return Boolean(
    Object.keys(errors.constraints).length ||
      errors.default_value ||
      errors.icon ||
      Object.keys(errors.rules).length,
  )
}

/** Delete preview: how many entities hold a value for the property, plus the confirmation fingerprint. */
export function usePropertyImpact(workspaceId: string, nodeTypeId: string, propertyId: string | null) {
  return useQuery({
    queryKey: [...ontologyKeys.nodeTypes(workspaceId), "property-impact", nodeTypeId, propertyId] as const,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/properties/{property_id}/impact", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId, property_id: propertyId ?? "" } },
        }),
      ),
    enabled: propertyId !== null,
    staleTime: 0,
    gcTime: 0,
  })
}

/** Permanently delete a property and all its values (administrators). */
export function useDeletePropertyDef(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({
      nodeTypeId,
      property,
      fingerprint,
    }: {
      nodeTypeId: string
      property: { id: string; version: number }
      fingerprint: string
    }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/properties/{property_id}/delete", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeTypeId, property_id: property.id } },
          headers: ifMatch(property.version),
          body: { confirm_fingerprint: fingerprint },
        }),
      ),
    onSettled: invalidate,
  })
}

/** Save the order of a type's properties in one step (administrators). */
export function useReorderProperties(workspaceId: string) {
  const invalidate = useInvalidateOntology(workspaceId)
  return useMutation({
    mutationFn: ({ nodeType, propertyIds }: { nodeType: NodeType; propertyIds: string[] }) =>
      unwrap(
        api.PUT("/api/v1/workspaces/{workspace_id}/node-types/{node_type_id}/property-order", {
          params: { path: { workspace_id: workspaceId, node_type_id: nodeType.id } },
          body: { property_ids: propertyIds, expected_version: nodeType.version },
        }),
      ),
    onSettled: invalidate,
  })
}
