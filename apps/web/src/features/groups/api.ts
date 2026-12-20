import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { ifMatch } from "@/features/ontology/api"

import { groupKeys } from "./keys"

export type GroupDefinition = components["schemas"]["GroupDefinitionOut"]
export type GroupCategory = components["schemas"]["GroupCategoryOut"]
export type GroupValue = components["schemas"]["GroupValueOut"]
type GroupCreate = components["schemas"]["GroupCreateIn"]
type GroupUpdate = components["schemas"]["GroupUpdateIn"]
type CategoryCreate = components["schemas"]["GroupCategoryIn"]
type CategoryUpdate = components["schemas"]["GroupCategoryUpdateIn"]

export { groupKeys }

export function useGroups(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: groupKeys.values(workspaceId),
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/groups", {
      params: { path: { workspace_id: workspaceId } },
    })),
    enabled,
  })
}

export function useGroupCategories(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: groupKeys.categories(workspaceId),
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/group-categories", {
      params: { path: { workspace_id: workspaceId } },
    })),
    enabled,
  })
}

/** The categories that apply to a node type (Power & interest included when the type has it). */
export function categoriesFor(categories: readonly GroupCategory[] | undefined, nodeTypeId: string | undefined): GroupCategory[] {
  if (!nodeTypeId) return []
  return (categories ?? []).filter((category) => category.node_type_ids.includes(nodeTypeId))
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The record's values in one (non built-in) category, by label, in the record's order. */
export function valuesIn(category: GroupCategory, groups: readonly string[]): string[] {
  return groups.filter((group) => category.values.some((value) => same(value.name, group)))
}

/** The groups array with the category's value replaced by `value` ("" clears it); other categories are untouched. */
export function withCategoryValue(category: GroupCategory, groups: readonly string[], value: string): string[] {
  const rest = groups.filter((group) => !category.values.some((item) => same(item.name, group)))
  return value ? [...rest, value] : rest
}

function useInvalidateGroups(workspaceId: string, records: boolean) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: groupKeys.values(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: groupKeys.categories(workspaceId) })
    if (records) {
      void queryClient.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
    }
  }
}

export function useCreateGroup(workspaceId: string) {
  const invalidate = useInvalidateGroups(workspaceId, false)
  return useMutation({
    mutationFn: (body: GroupCreate) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/groups", {
      params: { path: { workspace_id: workspaceId } }, body,
    })),
    onSuccess: invalidate,
  })
}

export function useUpdateGroup(workspaceId: string) {
  const invalidate = useInvalidateGroups(workspaceId, true)
  return useMutation({
    mutationFn: ({ group, body }: { group: { id: string; version: number }; body: GroupUpdate }) =>
      unwrap(api.PATCH("/api/v1/workspaces/{workspace_id}/groups/{group_id}", {
        params: { path: { workspace_id: workspaceId, group_id: group.id } },
        headers: ifMatch(group.version),
        body,
      })),
    onSuccess: invalidate,
  })
}

export function useCreateGroupCategory(workspaceId: string) {
  const invalidate = useInvalidateGroups(workspaceId, false)
  return useMutation({
    mutationFn: (body: CategoryCreate) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/group-categories", {
      params: { path: { workspace_id: workspaceId } }, body,
    })),
    onSuccess: invalidate,
  })
}

export function useUpdateGroupCategory(workspaceId: string) {
  const invalidate = useInvalidateGroups(workspaceId, true)
  return useMutation({
    mutationFn: ({ category, body }: { category: { id: string; version: number }; body: CategoryUpdate }) =>
      unwrap(api.PATCH("/api/v1/workspaces/{workspace_id}/group-categories/{category_id}", {
        params: { path: { workspace_id: workspaceId, category_id: category.id } },
        headers: ifMatch(category.version),
        body,
      })),
    onSuccess: invalidate,
  })
}
