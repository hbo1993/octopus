import { queryOptions, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { isApiError } from "@/api/problem"
import type { Claim, Node, NodeCreate, NodeUpdate, PropertyDef } from "@/api/types"
import { graphKeys } from "@/features/graph/keys"
import { ifMatch } from "@/features/ontology/api"
import { relationshipKeys } from "@/features/relationships/keys"
import { VALIDITY_CODE_COPY } from "@/features/relationships/validity"
import { workspaceKeys } from "@/features/workspaces/api"

export interface EntityFilters {
  type: string | null
  q: string
  includeArchived: boolean
  excludeOpportunities?: boolean
  /** Leave out events and milestones, which have their own pages. */
  excludeBuiltIn?: boolean
  /** Add each item's active property values (the type table view); sent only together with `type`. */
  withProperties?: boolean
  /** Claim filters on the node's own claim (G09); null/omitted = any. */
  claimType?: Claim["claim_type"] | null
  verification?: Claim["verification"] | null
  origin?: Claim["origin"] | null
}

export const PAGE_SIZE = 50

/** All under ["w", workspaceId, ...] so switching workspaces drops them. */
export const entityKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "nodes"] as const,
  list: (workspaceId: string, filters: EntityFilters) => [...entityKeys.all(workspaceId), "list", filters] as const,
  detail: (workspaceId: string, nodeId: string) => [...entityKeys.all(workspaceId), "detail", nodeId] as const,
  impact: (workspaceId: string, nodeId: string) => [...entityKeys.all(workspaceId), "impact", nodeId] as const,
}

export function useNodes(workspaceId: string, filters: EntityFilters, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    enabled: options.enabled ?? true,
    queryKey: entityKeys.list(workspaceId, filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes", {
          params: {
            path: { workspace_id: workspaceId },
            query: {
              ...(filters.type ? { type: filters.type } : {}),
              ...(filters.type && filters.withProperties ? { with_properties: true } : {}),
              ...(filters.q.trim() ? { q: filters.q.trim() } : {}),
              ...(filters.excludeOpportunities ? { exclude_opportunities: true } : {}),
              ...(filters.excludeBuiltIn ? { exclude_built_in: true } : {}),
              ...(filters.includeArchived ? { include_archived: true } : {}),
              ...(filters.claimType ? { claim_type: filters.claimType } : {}),
              ...(filters.verification ? { verification: filters.verification } : {}),
              ...(filters.origin ? { origin: filters.origin } : {}),
              limit: PAGE_SIZE,
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.next_cursor,
  })
}

export function nodeQuery(workspaceId: string, nodeId: string) {
  return queryOptions({
    queryKey: entityKeys.detail(workspaceId, nodeId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}", {
          params: { path: { workspace_id: workspaceId, node_id: nodeId } },
        }),
      ),
    staleTime: 15_000,
    retry: (count, error) => !isApiError(error) && count < 1,
  })
}

export function useNode(workspaceId: string, nodeId: string) {
  return useQuery(nodeQuery(workspaceId, nodeId))
}

/**
 * The entities with these ids (for example a 409's `conflicting_ids`), read through the same detail query as
 * the entity page. `data` is undefined while any is loading or when none could be read; `error` is true when
 * any could not be read (a since-deleted entity answers 404 like a foreign one).
 */
export function useNodesById(workspaceId: string, ids: string[], { enabled }: { enabled: boolean }) {
  return useQueries({
    queries: ids.map((id) => ({ ...nodeQuery(workspaceId, id), enabled })),
    combine: (results) => {
      const loaded = results.flatMap((r) => (r.data && !r.isError ? [r.data] : []))
      const error = results.some((r) => r.isError)
      const pending = results.some((r) => r.isPending)
      return { data: pending || (error && loaded.length === 0) ? undefined : loaded, error, pending }
    },
  })
}

function useAfterWrite(workspaceId: string, { related = false }: { related?: boolean } = {}) {
  const queryClient = useQueryClient()
  return (node?: Node) => {
    if (node) queryClient.setQueryData(entityKeys.detail(workspaceId, node.id), node)
    void queryClient.invalidateQueries({ queryKey: [...entityKeys.all(workspaceId), "list"] })
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
    // A rename, archive or restore changes how this entity appears in others' relationship lists
    // and in graph views (archived endpoints hide their relationships).
    if (related) {
      void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    }
  }
}

/**
 * `acknowledge_duplicates` defaults to false on the server (not required in the OpenAPI schema); it is sent
 * only for "Create anyway". The generated type marks defaulted fields as required, hence the cast below.
 */
export type NodeCreateBody = Omit<NodeCreate, "acknowledge_duplicates" | "is_important"> & { acknowledge_duplicates?: boolean; is_important?: boolean }

export function useCreateNode(workspaceId: string) {
  const after = useAfterWrite(workspaceId)
  return useMutation({
    mutationFn: (body: NodeCreateBody) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/nodes", { params: { path: { workspace_id: workspaceId } }, body: body as NodeCreate })),
    onSuccess: after,
  })
}

export function useUpdateNode(workspaceId: string) {
  const after = useAfterWrite(workspaceId, { related: true })
  return useMutation({
    mutationFn: ({ node, body }: { node: Pick<Node, "id" | "version">; body: NodeUpdate }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/nodes/{node_id}", {
          params: { path: { workspace_id: workspaceId, node_id: node.id } },
          headers: ifMatch(node.version),
          body,
        }),
      ),
    onSuccess: after,
  })
}

export function useSetNodeArchived(workspaceId: string) {
  const after = useAfterWrite(workspaceId, { related: true })
  return useMutation({
    mutationFn: ({ node, archive }: { node: Pick<Node, "id" | "version">; archive: boolean }) => {
      const params = { path: { workspace_id: workspaceId, node_id: node.id } }
      const headers = ifMatch(node.version)
      return unwrap(
        archive
          ? api.POST("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/archive", { params, headers })
          : api.POST("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/restore", { params, headers }),
      )
    },
    onSuccess: after,
  })
}

/**
 * Archive/delete preview: incident relationships (all lifecycles, capped server-side), counts and the
 * fingerprint the delete must echo. Always fetched fresh when a dialog opens; the server decides the
 * cascade, the UI only renders it.
 */
export function useNodeImpact(workspaceId: string, nodeId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    enabled,
    queryKey: entityKeys.impact(workspaceId, nodeId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/impact", {
          params: { path: { workspace_id: workspaceId, node_id: nodeId } },
        }),
      ),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

/** Hard delete with the confirmed preview's fingerprint. `node.version` should be the preview's version. */
export function useDeleteNode(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ node, fingerprint }: { node: Pick<Node, "id" | "version">; fingerprint: string }) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/delete", {
          params: { path: { workspace_id: workspaceId, node_id: node.id } },
          headers: ifMatch(node.version),
          body: { confirm_fingerprint: fingerprint },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...entityKeys.all(workspaceId), "list"] })
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    },
  })
}

export interface MappedFieldErrors {
  displayName?: string
  properties: Record<string, string>
  /** Errors located at ["aliases", i], by alias position. */
  aliases: Record<number, string>
  /** Errors located at ["property_validity", key, ...], by property key. */
  validity: Record<string, string>
  /** Errors located at ["participants", i, ...], by position in the submitted `participants`. */
  participants: Record<number, string>
  /** Errors located elsewhere (e.g. node_type_key); shown as a general message. */
  other: string[]
}

const CODE_COPY: Record<string, string> = {
  too_long: "This is too long.",
  out_of_range: "This is outside the allowed range.",
  invalid_date: "Enter a valid date for the chosen precision.",
  unknown_option: "Choose one of the listed options.",
  deprecated_option: "This option is deprecated and can't be chosen again.",
  duplicate_option: "Each option can be chosen once.",
  invalid_url: "Enter a web address starting with http:// or https://.",
  required: "This field is required.",
  unknown_property: "This property is not defined for this type.",
  duplicate_alias: "This alias repeats the name or another alias.",
  endpoint_not_allowed: "An entity of this type can't fill this role.",
  cardinality_violation: "This role can't take another participant here.",
  duplicate_relationship: "This participant is already linked in an overlapping period.",
  node_archived: "This entity is archived.",
  unknown_participant_role: "This role no longer exists. Reload the type.",
}

/** `invalid_format` depends on the datatype; other datatypes keep the server message. */
const INVALID_FORMAT_COPY: Partial<Record<PropertyDef["datatype"], string>> = {
  number: "Enter a number such as 12.5.",
  percentage: "Enter a number such as 12.5.",
  money: "Enter an amount such as 1250000.00 and choose a currency.",
  user_ref: "Choose a workspace member.",
}

/**
 * Map server 422 `loc`s onto form fields: ["properties", key, ...], ["display_name"] and ["aliases", i]. `defs` (the
 * type's property definitions) make datatype-dependent copy possible; without them the server `msg` is used.
 */
export function mapFieldErrors(error: unknown, defs: readonly Pick<PropertyDef, "key" | "datatype">[] = []): MappedFieldErrors {
  const mapped: MappedFieldErrors = { properties: {}, aliases: {}, validity: {}, participants: {}, other: [] }
  if (!isApiError(error, "validation_failed")) return mapped
  for (const { loc, code, msg } of error.fieldErrors) {
    const path = loc[0] === "body" ? loc.slice(1) : loc
    const datatype = path[0] === "properties" ? defs.find((d) => d.key === path[1])?.datatype : undefined
    // Group rules (one value per category, category not for this type) keep the server's sentence.
    const copy = code === "one_value_per_category" || code === "group_not_for_type" ? msg :
      path[0] === "property_validity"
        ? VALIDITY_CODE_COPY[code]
        : code === "invalid_format"
          ? datatype && INVALID_FORMAT_COPY[datatype]
          : CODE_COPY[code]
    const message = copy || msg || "This isn't valid."
    const aliasIndex = path[0] === "aliases" && path.length === 2 && /^\d+$/.test(String(path[1])) ? Number(path[1]) : null
    if (path[0] === "display_name") mapped.displayName ??= message
    else if (aliasIndex !== null) mapped.aliases[aliasIndex] ??= message
    else if (path[0] === "properties" && typeof path[1] === "string") mapped.properties[path[1]] ??= message
    else if (path[0] === "property_validity" && typeof path[1] === "string") mapped.validity[path[1]] ??= message
    else if (path[0] === "participants" && typeof path[1] === "number") mapped.participants[path[1]] ??= message
    else mapped.other.push(message)
  }
  return mapped
}
