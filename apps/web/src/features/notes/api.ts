import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { workspaceKeys } from "@/features/workspaces/api"

export type Note = components["schemas"]["NoteOut"]
export type NoteClaimType = Note["claim_type"]

/** Under the graph keys, so search results that match note text refresh with them. */
export const noteKeys = {
  list: (workspaceId: string, nodeId: string) =>
    [...workspaceKeys.all(workspaceId), "graph", "notes", nodeId] as const,
}

export function useNotes(workspaceId: string, nodeId: string) {
  return useQuery({
    queryKey: noteKeys.list(workspaceId, nodeId),
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/notes", {
          params: { path: { workspace_id: workspaceId, node_id: nodeId } },
        }),
      ),
  })
}

function useRefresh(workspaceId: string) {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "graph"] })
}

export function useAddNote(workspaceId: string, nodeId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: (body: components["schemas"]["NoteIn"]) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/nodes/{node_id}/notes", {
          params: { path: { workspace_id: workspaceId, node_id: nodeId } },
          body,
        }),
      ),
    onSuccess: refresh,
  })
}

export function useUpdateNote(workspaceId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: ({ note, body }: { note: Note; body: Omit<components["schemas"]["NoteUpdateIn"], "expected_version"> }) =>
      unwrap(
        api.PATCH("/api/v1/workspaces/{workspace_id}/notes/{note_id}", {
          params: { path: { workspace_id: workspaceId, note_id: note.id } },
          body: { ...body, expected_version: note.version },
        }),
      ),
    onSuccess: refresh,
  })
}

export function useArchiveNote(workspaceId: string) {
  const refresh = useRefresh(workspaceId)
  return useMutation({
    mutationFn: (note: Note) =>
      unwrap(
        api.POST("/api/v1/workspaces/{workspace_id}/notes/{note_id}/archive", {
          params: { path: { workspace_id: workspaceId, note_id: note.id } },
          body: { expected_version: note.version },
        }),
      ),
    onSuccess: refresh,
  })
}
