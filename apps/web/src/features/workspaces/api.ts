import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { WorkspaceCreate, WorkspaceSummary } from "@/api/types"

/** Org-level list (not workspace-scoped): only the caller's memberships. */
export const workspacesQueryOptions = queryOptions({
  queryKey: ["workspaces"] as const,
  queryFn: () => unwrap(api.GET("/api/v1/workspaces")),
  staleTime: 30_000,
})

/** All workspace-scoped keys start with ["w", workspaceId, …]. */
export const workspaceKeys = {
  all: (workspaceId: string) => ["w", workspaceId] as const,
  detail: (workspaceId: string) => ["w", workspaceId, "detail"] as const,
  members: (workspaceId: string) => ["w", workspaceId, "members"] as const,
  audit: (workspaceId: string) => ["w", workspaceId, "audit"] as const,
}

export function workspaceQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: workspaceKeys.detail(workspaceId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}", {
          params: { path: { workspace_id: workspaceId } },
        }),
      ),
    staleTime: 30_000,
  })
}

export function useWorkspaces() {
  return useQuery(workspacesQueryOptions)
}

export function useWorkspace(workspaceId: string, options: { enabled?: boolean } = {}) {
  return useQuery({ ...workspaceQueryOptions(workspaceId), enabled: options.enabled ?? true })
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: WorkspaceCreate) => unwrap(api.POST("/api/v1/workspaces", { body })),
    onSuccess: (created) => {
      queryClient.setQueryData<WorkspaceSummary[]>(["workspaces"], (old) => [
        ...(old ?? []),
        { id: created.id, name: created.name, role: created.role },
      ])
      void queryClient.invalidateQueries({ queryKey: ["workspaces"] })
    },
  })
}

/**
 * Permanently delete a workspace (only the administrator who created it; `If-Match` is the
 * workspace version and the body repeats its exact name). On success the caller navigates away
 * first, then calls `forgetWorkspace` so no cached data of the deleted workspace stays in memory.
 */
export function useDeleteWorkspace(workspaceId: string) {
  return useMutation({
    mutationFn: ({ version, confirmName }: { version: number; confirmName: string }) =>
      unwrap(
        api.DELETE("/api/v1/workspaces/{workspace_id}", {
          params: { path: { workspace_id: workspaceId } },
          headers: { "If-Match": `"${version}"` },
          body: { confirm_name: confirmName },
        }),
      ),
  })
}

/** Remove every trace of a deleted workspace from the client: cached queries and the last-workspace pointer. */
export function forgetWorkspace(queryClient: QueryClient, workspaceId: string) {
  queryClient.removeQueries({ queryKey: workspaceKeys.all(workspaceId) })
  queryClient.setQueryData<WorkspaceSummary[]>(["workspaces"], (old) => old?.filter((w) => w.id !== workspaceId))
  void queryClient.invalidateQueries({ queryKey: ["workspaces"] })
  if (lastWorkspace.get() === workspaceId) lastWorkspace.clear()
}

/**
 * Drop cached data for every workspace other than `keepWorkspaceId`
 * (SEC03 / A06: switching workspace must not leave other tenants' data in memory).
 */
export function removeOtherWorkspaceQueries(queryClient: QueryClient, keepWorkspaceId: string | null) {
  queryClient.removeQueries({
    queryKey: ["w"],
    predicate: (query) => query.queryKey[1] !== keepWorkspaceId,
  })
}

const LAST_WORKSPACE_KEY = "octopus.lastWorkspaceId"

/** Only the workspace ID (no names or content) is kept in localStorage. */
export const lastWorkspace = {
  get(): string | null {
    try {
      return window.localStorage.getItem(LAST_WORKSPACE_KEY)
    } catch {
      return null
    }
  },
  set(id: string) {
    try {
      window.localStorage.setItem(LAST_WORKSPACE_KEY, id)
    } catch {
      /* storage unavailable: ignore */
    }
  },
  clear() {
    try {
      window.localStorage.removeItem(LAST_WORKSPACE_KEY)
    } catch {
      /* ignore */
    }
  },
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string) {
  return UUID_RE.test(value)
}
