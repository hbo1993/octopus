import { useMemo } from "react"

import type { components } from "@/api/schema"
import type { NodeType } from "@/api/types"
import { useNodesById } from "@/features/entities/api"
import type { ViewExtras } from "@/features/graph/view"
import { useRelationshipsById } from "@/features/relationships/api"

type Answer = components["schemas"]["AskOut"]
export type AnswerCitation = Pick<components["schemas"]["Citation"], "id" | "kind">
export type AnswerEvidence = { id: string; citations: AnswerCitation[] }

export function answerCitations(answer: Answer): AnswerCitation[] {
  return [...new Map(
    [...answer.findings, ...(answer.advice?.actions ?? [])].flatMap((item) =>
      item.citations.map(({ kind, id }) => [`${kind}:${id}`, { kind, id }] as const),
    ),
  ).values()]
}

export function useAnswerEvidence(workspaceId: string, evidence: AnswerEvidence | undefined, types: NodeType[] | undefined) {
  const citations = evidence?.citations
  const relationships = useRelationshipsById(workspaceId, citations?.filter((item) => item.kind === "relationship").map((item) => item.id) ?? [])
  const edges = useMemo(() => relationships.data.filter((edge) => edge.lifecycle === "active" && !edge.ended), [relationships.data])
  const nodeIds = [...new Set([
    ...(citations?.filter((item) => item.kind === "node").map((item) => item.id) ?? []),
    ...edges.flatMap((edge) => [edge.source.id, edge.target.id]),
  ])]
  const nodes = useNodesById(workspaceId, nodeIds, { enabled: Boolean(citations) })

  return useMemo(() => {
    if (!citations || relationships.pending || nodes.pending) return undefined

    const typesById = new Map(types?.map((type) => [type.id, type]))
    const extras: ViewExtras = {
      nodes: (nodes.data ?? []).filter((node) => node.lifecycle === "active").map((node) => ({
        ...node,
        type: { ...node.type, color: typesById.get(node.type.id)?.color },
        depth: 0,
        expandable: true,
        neighbour_count: 0,
        cross_group_neighbour_count: 0,
      })),
      edges: edges.map((edge) => ({
        id: edge.id,
        type_key: edge.type.key,
        source_id: edge.source.id,
        target_id: edge.target.id,
        label: edge.label_from_source,
        inverse_label: edge.label_from_target,
        is_symmetric: edge.type.is_symmetric,
      })),
    }
    return extras
  }, [citations, relationships.pending, nodes.pending, nodes.data, edges, types])
}
