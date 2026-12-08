import { queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { Member, MemberAdd, Role } from "@/api/types"
import { workspaceKeys } from "@/features/workspaces/api"

export function membersQueryOptions(workspaceId: string) {
  return queryOptions({
    queryKey: workspaceKeys.members(workspaceId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/members", {
          params: { path: { workspace_id: workspaceId } },
        }),
      ),
    staleTime: 15_000,
  })
}

export function useMembers(workspaceId: string, options: { enabled?: boolean } = {}) {
  return useQuery({ ...membersQueryOptions(workspaceId), enabled: options.enabled ?? true })
}

function useInvalidateMembership(workspaceId: string) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
    // The caller's own role may have changed.
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: ["workspaces"] })
  }
}

export function useAddMember(workspaceId: string) {
  const invalidate = useInvalidateMembership(workspaceId)
  return useMutation({
    mutationFn: (body: MemberAdd) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/members", {
          params: { path: { workspace_id: workspaceId } },
          body,
        }),
      ),
    onSuccess: invalidate,
  })
}

export function useChangeMemberRole(workspaceId: string) {
  const invalidate = useInvalidateMembership(workspaceId)
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/members/{user_id}", {
          params: { path: { workspace_id: workspaceId, user_id: userId } },
          body: { role },
        }),
      ),
    onSettled: invalidate,
  })
}

export function useRemoveMember(workspaceId: string) {
  const invalidate = useInvalidateMembership(workspaceId)
  return useMutation({
    mutationFn: (member: Member) =>
      unwrap(
        api.DELETE("/api/v1/workspaces/{workspace_id}/members/{user_id}", {
          params: { path: { workspace_id: workspaceId, user_id: member.user_id } },
        }),
      ),
    onSettled: invalidate,
  })
}

export function useAuditEvents(workspaceId: string, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: workspaceKeys.audit(workspaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/audit", {
          params: {
            path: { workspace_id: workspaceId },
            query: pageParam ? { cursor: pageParam } : {},
          },
        }),
      ),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: options.enabled ?? true,
  })
}
