import { ArrowLeft, Scan } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import type { components } from "@/api/schema"
import { Button } from "@/components/ui/button"
import { useNodesById } from "@/features/entities/api"
import { mergeView, toCanvasElements } from "@/features/graph/view"
import { useNodeTypes } from "@/features/ontology/api"
import { useRelationshipsById } from "@/features/relationships/api"
import { GraphCanvas, type GraphCanvasHandle } from "@/graph/GraphCanvas"

export type AnswerCitation = Pick<components["schemas"]["Citation"], "id" | "kind">

export function AnswerEvidenceGraph({ workspaceId, citations, active, onClose }: {
  workspaceId: string
  citations: AnswerCitation[]
  active: boolean
  onClose: () => void
}) {
  const relationships = useRelationshipsById(workspaceId, citations.filter((item) => item.kind === "relationship").map((item) => item.id))
  const edges = relationships.flatMap(({ data, isError }) =>
    data && !isError && data.lifecycle === "active" && !data.ended ? [data] : [],
  )
  const nodeIds = [...new Set([
    ...citations.filter((item) => item.kind === "node").map((item) => item.id),
    ...edges.flatMap((edge) => [edge.source.id, edge.target.id]),
  ])]
  const nodes = useNodesById(workspaceId, nodeIds, { enabled: true })
  const types = useNodeTypes(workspaceId)
  const typesById = new Map(types.data?.map((type) => [type.id, type]))
  const view = mergeView([], {
    nodes: (nodes.data ?? []).filter((node) => node.lifecycle === "active").map((node) => ({
      ...node,
      type: { ...node.type, color: typesById.get(node.type.id)?.color },
      depth: 0,
      expandable: false,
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
  })
  const elements = toCanvasElements(view, new Map(types.data?.map((type) => [type.id, type.icon])), {
    collapseAssociations: false,
  })
  const highlighted = [...elements.nodes.map((node) => node.id), ...elements.edges.map((edge) => edge.id)]
  const pending = relationships.some((relationship) => relationship.isPending) || nodes.pending
  const incomplete = citations.some((item) => !(item.kind === "node" ? view.nodes : view.edges).has(item.id))
  const [selected, setSelected] = useState<string[]>([])
  const selectedNode = view.nodes.get(selected[0])
  const selectedEdge = view.edges.get(selected[0])
  const heading = useRef<HTMLHeadingElement>(null)
  const canvas = useRef<GraphCanvasHandle>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <section aria-labelledby="answer-evidence-title" className="absolute inset-0 z-20 flex flex-col bg-background"
      onKeyDownCapture={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}>
      <header className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2">
        <Button size="sm" variant="outline" onClick={onClose}><ArrowLeft aria-hidden /> Back to graph</Button>
        <h2 ref={heading} id="answer-evidence-title" tabIndex={-1} className="mr-auto text-base font-semibold">Answer evidence</h2>
        <Button size="icon-sm" variant="outline" aria-label="Fit evidence graph" disabled={!elements.nodes.length}
          onClick={() => canvas.current?.fit()}><Scan aria-hidden /></Button>
      </header>
      {pending ? <p role="status" className="p-4 text-sm text-muted-foreground">Loading graph evidence…</p> : (
        <>
          {incomplete ? (
            <p role="status" className="border-b px-3 py-2 text-sm text-muted-foreground">
              {elements.nodes.length ? "Some cited records are no longer available in the current graph." : "The cited records are no longer available in the current graph."}
            </p>
          ) : null}
          {elements.nodes.length > 0 ? (
            <>
              <GraphCanvas ref={canvas} label="Graph of answer evidence" publishTestHook={active}
                elements={elements} positions={{}} layout={{ strategy: "organic", runToken: 0, fitRevision: highlighted.join(":") }}
                selection={selected} activeId={selected[0]} overlays={{ highlight: highlighted }}
                interaction={{ connect: false, dragPin: false }}
                on={{
                  select: setSelected,
                  activate: (id) => setSelected([id]),
                  connectRequest: () => {},
                  positionsChanged: () => {},
                  expandRequest: () => {},
                  keyCommand: (command) => {
                    if (command === "open" && selected[0]) canvas.current?.center(selected[0])
                  },
                }} />
              <p role="status" className="border-t bg-card px-3 py-2 text-xs text-muted-foreground">
                {selectedNode?.display_name ?? (selectedEdge
                  ? [view.nodes.get(selectedEdge.source_id)?.display_name, selectedEdge.label, view.nodes.get(selectedEdge.target_id)?.display_name].join(" ")
                  : `${elements.nodes.length} cited or connected entities · ${elements.edges.length} cited relationships`)}
              </p>
            </>
          ) : null}
        </>
      )}
    </section>
  )
}
