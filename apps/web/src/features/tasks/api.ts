import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { ApiError, errorMessage } from "@/api/problem"
import type { components } from "@/api/schema"
import { entityKeys } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { ifMatch } from "@/features/ontology/api"
import { relationshipKeys } from "@/features/relationships/keys"
import { workspaceKeys } from "@/features/workspaces/api"

export type Task = components["schemas"]["TaskOut"]
export type TaskInput = components["schemas"]["TaskInput"]
export type TaskAnswer = components["schemas"]["TaskResolveIn"]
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

/**
 * Answer an actionable task (If-Match: the task version). `same` merges the related record into the other
 * one on the server, so records, links and graph views are refreshed as well as the task list.
 */
export function useResolveTask(workspaceId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ task, body }: { task: Pick<Task, "id" | "version">; body: TaskAnswer }) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/tasks/{task_id}/resolve", {
        params: { path: { workspace_id: workspaceId, task_id: task.id } },
        headers: ifMatch(task.version),
        body,
      })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: taskKey(workspaceId) })
      void client.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
      void client.invalidateQueries({ queryKey: relationshipKeys.all(workspaceId) })
      void client.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
      void client.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
    },
  })
}

/** Plain messages for the resolve endpoint's error codes; anything else uses the shared Problem copy. */
export function resolveErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "fields_still_missing")
      return error.labels.length ? `Still missing: ${error.labels.join(", ")}.` : "Some fields are still missing."
    if (error.code === "task_closed") return "This task is already closed. Reload to see the latest list."
    if (error.code === "versions_required") return "Reload both records and try again."
    if (error.code === "answer_not_allowed") return "This answer doesn't apply to this task."
    if (error.code === "date_required") return "Give the date."
    if (error.code === "type_unavailable") return "The event or milestone type no longer exists. Add it from the graph instead."
    if (error.code === "possible_duplicate") return "A record with this name already exists. Change the name, or close this task with Done."
    if (error.code === "milestone_date_required" || error.code === "event_date_required") return "Give the date."
    if (error.code === "cannot_merge")
      return `These records can't be merged${error.detail ? `: ${error.detail.replace(/\.$/, "")}` : ""}.`
    if (error.type === "version_conflict") return "This task or one of its records changed meanwhile. Reload and try again."
  }
  return errorMessage(error)
}

export const isOpen = (task: Task) => task.status === "open" || task.status === "in_progress"

/** Both records of a same_records task, or undefined for a legacy task whose match could not be found. */
export function recordPair(task: Task) {
  if (task.kind !== "same_records" || !task.related_node_id || !task.other_node_id) return undefined
  return {
    related: { id: task.related_node_id, name: task.related_node_name ?? "Imported record" },
    other: { id: task.other_node_id, name: task.other_node_name ?? "Existing record" },
  }
}
