import { useMutation, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import { entityKeys } from "@/features/entities/api"
import { ifMatch } from "@/features/ontology/api"
import { opportunityKey } from "@/features/opportunities/api"
import type { MedpiccTag } from "@/features/opportunities/medpicc"
import { workspaceKeys } from "@/features/workspaces/api"

import { graphKeys } from "./keys"
import type { PowerInterest } from "./powerInterest"

/**
 * Moving a card from one column of the grouped graph to another. Each move is an ordinary edit
 * through the same API as the inspector (validated, versioned, audited): the node's groups, its
 * power / interest, or its MEDPICC tags for the selected opportunity. Lanes are keyed by the
 * record's value in the chosen group category, the power / interest value, or the first tag; "" is the "Ungrouped", "Not set" or "Untagged" column.
 */
export type NodeMove =
  /** `category`: every value name of the category the columns show; `to` "" clears it. */
  | { kind: "group"; nodeId: string; category: readonly string[]; to: string }
  | { kind: "power_interest"; nodeId: string; to: PowerInterest | "" }
  | { kind: "medpicc"; nodeId: string; opportunityId: string; from: MedpiccTag | ""; to: MedpiccTag | "" }

const nodePath = "/api/v1/workspaces/{workspace_id}/nodes/{node_id}"
const tagPath = "/api/v1/workspaces/{workspace_id}/opportunities/{opportunity_id}/medpicc/{node_id}"

/**
 * The groups after moving into `to` within one category: every value of that category (`category`,
 * names compared without case) is replaced by `to` ("" clears it); other categories are kept.
 */
export function movedGroups(groups: readonly string[], category: readonly string[], to: string): string[] {
  const inCategory = new Set(category.map((name) => name.toLowerCase()))
  const rest = groups.filter((group) => !inCategory.has(group.toLowerCase()) && group.toLowerCase() !== to.toLowerCase())
  return to ? [to, ...rest] : rest
}

/** The tags after moving out of `from` into `to`; `to` comes first so the card lands in its column. */
export function movedTags(tags: readonly MedpiccTag[], from: MedpiccTag | "", to: MedpiccTag | ""): MedpiccTag[] {
  if (!to) return []
  return [to, ...tags.filter((tag) => tag !== from && tag !== to)]
}

export function useMoveNode(workspaceId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (move: NodeMove) => {
      if (move.kind === "medpicc") {
        const params = { path: { workspace_id: workspaceId, opportunity_id: move.opportunityId, node_id: move.nodeId } }
        const current = await unwrap(api.GET(tagPath, { params }))
        return unwrap(api.PATCH(tagPath, {
          params,
          body: { tags: movedTags(current.tags, move.from, move.to), expected_version: current.version },
        }))
      }
      const path = { workspace_id: workspaceId, node_id: move.nodeId }
      // Read the record first: the move needs its current version, groups and save mode.
      const node = await unwrap(api.GET(nodePath, { params: { path } }))
      const mode = node.saved_as_draft ? "draft" as const : "active" as const
      const body = move.kind === "group"
        ? { groups: movedGroups(node.groups ?? [], move.category, move.to), mode }
        : { power_interest: move.to || "clear" as const, mode }
      return unwrap(api.PATCH(nodePath, { params: { path }, headers: ifMatch(node.version), body }))
    },
    onSettled: (_result, _error, move) => {
      void client.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
      void client.invalidateQueries({ queryKey: entityKeys.all(workspaceId) })
      void client.invalidateQueries({ queryKey: workspaceKeys.audit(workspaceId) })
      if (move.kind === "medpicc") {
        void client.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "medpicc", move.opportunityId] })
        void client.invalidateQueries({ queryKey: opportunityKey(workspaceId, move.opportunityId) })
      }
    },
  })
}
