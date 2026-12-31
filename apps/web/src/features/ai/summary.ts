import { useMutation, useQuery } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { workspaceKeys } from "@/features/workspaces/api"

const prompt = (name: string) =>
  `Tell me about ${name} in a few short, friendly paragraphs, the way a colleague would brief someone before a meeting: ` +
  "who they are, who they work with and how, and anything notable that happened or is coming up. " +
  "Write for someone who has never seen a database or a graph: no technical words such as node, type, relationship, property, record, event or status. " +
  "Tell what happened as a plain sentence in the past tense with a natural date, for example \"Demo PM visited DGE on 20 Dec 2026\". " +
  "Tell what is planned as a plan in the future tense, for example \"Demo PM plans to visit DGE on 4 Jan 2027\". " +
  "Never quote an item's title, never write dates as 2026-12-20, and never say \"confirmed\", \"took place\" or \"which is today\". " +
  "Only say what is known; do not mention what is missing, unknown or empty, and do not list sections that have nothing in them. " +
  "Keep it fluent and cite what you use."

/**
 * Octopilot overview of one record, on request. It asks the same read-only chat agent as the AI panel,
 * scoped to this record, and is not saved to the chat history. It never changes the graph.
 */
export function useEntitySummary(workspaceId: string, nodeId: string, name: string) {
  const scope = { path: { workspace_id: workspaceId } }
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
  })
  const summary = useMutation({
    mutationKey: ["entity-summary", workspaceId, nodeId],
    mutationFn: () => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/chat", {
      params: scope,
      body: { request: prompt(name), request_id: crypto.randomUUID(), focus_node_id: nodeId, selection_id: nodeId, model: "auto", web: false },
    })),
    gcTime: 0,
  })
  return { available: status.data?.provider === "anthropic", summary }
}

export type EntitySummaryState = ReturnType<typeof useEntitySummary>
