import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useMemo } from "react"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { ifMatch } from "@/features/ontology/api"
import { workspaceKeys } from "@/features/workspaces/api"

export type EventChannel = components["schemas"]["EventChannelOut"]
export type ChannelIconKey = EventChannel["icon_key"]
type ChannelCreate = components["schemas"]["EventChannelIn"]
type ChannelUpdate = components["schemas"]["EventChannelUpdateIn"]

export const channelKeys = {
  /** The workspace's event channels, archived ones included (GET /event-channels). */
  list: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "event-channels"] as const,
}

/** Every channel of the workspace in order, archived ones flagged. Any member reads it. */
export function useEventChannels(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: channelKeys.list(workspaceId),
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/event-channels", {
      params: { path: { workspace_id: workspaceId } },
    })),
    enabled,
    staleTime: 60_000,
  })
}

/** Channel id → channel, for joining names and icons onto events. */
export function useChannelMap(workspaceId: string, enabled = true): ReadonlyMap<string, EventChannel> {
  const { data } = useEventChannels(workspaceId, enabled)
  return useMemo(() => new Map((data ?? []).map((channel) => [channel.id, channel])), [data])
}

/** "Meeting", or "Meeting (archived)" for an archived channel an event still holds. */
export function channelName(channel: EventChannel): string {
  return channel.archived ? `${channel.name} (archived)` : channel.name
}

function useInvalidateChannels(workspaceId: string) {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: channelKeys.list(workspaceId) })
}

export function useCreateEventChannel(workspaceId: string) {
  const invalidate = useInvalidateChannels(workspaceId)
  return useMutation({
    mutationFn: (body: ChannelCreate) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/event-channels", {
      params: { path: { workspace_id: workspaceId } }, body,
    })),
    onSuccess: invalidate,
  })
}

export function useUpdateEventChannel(workspaceId: string) {
  const invalidate = useInvalidateChannels(workspaceId)
  return useMutation({
    mutationFn: ({ channel, body }: { channel: { id: string; version: number }; body: ChannelUpdate }) =>
      unwrap(api.PATCH("/api/v1/workspaces/{workspace_id}/event-channels/{channel_id}", {
        params: { path: { workspace_id: workspaceId, channel_id: channel.id } },
        headers: ifMatch(channel.version),
        body,
      })),
    onSuccess: invalidate,
  })
}

export function useReorderEventChannels(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (channelIds: string[]) => unwrap(api.PUT("/api/v1/workspaces/{workspace_id}/event-channel-order", {
      params: { path: { workspace_id: workspaceId } }, body: { channel_ids: channelIds },
    })),
    onSuccess: (list) => queryClient.setQueryData(channelKeys.list(workspaceId), list),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: channelKeys.list(workspaceId) }),
  })
}
