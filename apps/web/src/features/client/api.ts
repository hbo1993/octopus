import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { workspaceKeys } from "@/features/workspaces/api"

export type ClientEntry = components["schemas"]["ClientEntryOut"]
export type ClientEntryIn = components["schemas"]["ClientEntryIn"]
export type ClientClaimType = ClientEntry["claim_type"]

export const CLIENT_CLAIM_TYPES: { key: ClientClaimType; label: string }[] = [
  { key: "observation", label: "Observation" },
  { key: "fact", label: "Fact" },
  { key: "assumption", label: "Assumption" },
  { key: "proposal", label: "Proposal" },
]
export const clientClaimLabel = (key: ClientClaimType) =>
  CLIENT_CLAIM_TYPES.find((c) => c.key === key)?.label ?? key

export const clientKeys = {
  list: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "client-entries"] as const,
}

export function useClientEntries(workspaceId: string) {
  return useQuery({
    queryKey: clientKeys.list(workspaceId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/client-entries", {
          params: { path: { workspace_id: workspaceId } },
        }),
      ),
  })
}

function useRefresh(workspaceId: string) {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: clientKeys.list(workspaceId) })
}

export function useAddClientEntry(workspaceId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: (body: ClientEntryIn) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/client-entries", {
          params: { path: { workspace_id: workspaceId } },
          body,
        }),
      ),
    onSuccess: refresh,
  })
}

export function useUpdateClientEntry(workspaceId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: ({ entry, body }: {
      entry: ClientEntry
      body: Omit<components["schemas"]["ClientEntryUpdateIn"], "expected_version">
    }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/client-entries/{entry_id}", {
          params: { path: { workspace_id: workspaceId, entry_id: entry.id } },
          body: { ...body, expected_version: entry.version },
        }),
      ),
    onSettled: refresh,
  })
}

export function useArchiveClientEntry(workspaceId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: (entry: ClientEntry) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/client-entries/{entry_id}/archive", {
          params: { path: { workspace_id: workspaceId, entry_id: entry.id } },
          body: { expected_version: entry.version },
        }),
      ),
    onSuccess: refresh,
  })
}
