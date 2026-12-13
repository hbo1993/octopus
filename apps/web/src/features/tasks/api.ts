import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { workspaceKeys } from "@/features/workspaces/api"

export type Task = components["schemas"]["TaskOut"]
export type TaskInput = components["schemas"]["TaskInput"]
export const taskStatuses = { open: "Open", in_progress: "In progress", done: "Done", archived: "Archived" } as const
const collection = "/api/v1/workspaces/{workspace_id}/tasks"
export const taskKey = (workspaceId: string) => [...workspaceKeys.all(workspaceId), "tasks"] as const

export function useTasks(workspaceId: string) {
  return useQuery({
    queryKey: taskKey(workspaceId),
    queryFn: () => unwrap(api.GET(collection, { params: { path: { workspace_id: workspaceId } } })),
  })
}

export function useSaveTask(workspaceId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ task, body }: { task?: Task; body: TaskInput }) =>
      task
        ? unwrap(api.PATCH("/api/v1/workspaces/{workspace_id}/tasks/{task_id}", {
          params: { path: { workspace_id: workspaceId, task_id: task.id } },
          body: { ...body, expected_version: task.version },
        }))
        : unwrap(api.POST(collection, { params: { path: { workspace_id: workspaceId } }, body })),
    onSuccess: () => void client.invalidateQueries({ queryKey: taskKey(workspaceId) }),
  })
}
