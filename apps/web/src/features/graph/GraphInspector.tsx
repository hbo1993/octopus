import { Link } from "@tanstack/react-router"
import { Crosshair, ExternalLink, Expand, Plus, X } from "lucide-react"
import { useEffect, useRef } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { TypeChip } from "@/features/relationships/TypeChip"

import { groupByLabel, incidentEdges, type GraphView } from "./view"

/** Node summary panel opened with Enter / double-click / "Details". */
export function GraphInspector({
  workspaceId,
  view,
  nodeId,
  isFocus,
  canEdit,
  onClose,
  onSelect,
  onExpand,
  onFocus,
  onConnect,
}: {
  workspaceId: string
  view: GraphView
  nodeId: string
  isFocus: boolean
  canEdit: boolean
  onClose: () => void
  onSelect: (id: string) => void
  onExpand: (id: string) => void
  onFocus: (id: string) => void
  onConnect: (id: string) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [nodeId])
  const node = view.nodes.get(nodeId)
  if (!node) return null
  const groups = groupByLabel(incidentEdges(view, nodeId))

  return (
    <aside aria-labelledby="graph-inspector-title" className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="eyebrow text-fg-faint">Inspector</span>
          <h2 id="graph-inspector-title" ref={heading} tabIndex={-1} className="flex items-center gap-2 break-words text-lg font-bold outline-none">
            <TypeChip label={node.type.label} color={node.type.color} />
            {node.display_name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{node.type.label}</Badge>
            {node.is_draft ? <Badge variant="outline">Incomplete</Badge> : null}
            {isFocus ? <Badge variant="outline">Focus</Badge> : null}
          </div>
        </div>
        <Button size="icon-sm" variant="ghost" aria-label="Close inspector" onClick={onClose}>
          <X aria-hidden />
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline">
          <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId }}>
            <ExternalLink aria-hidden /> Open entity page
          </Link>
        </Button>
        <Button size="sm" variant="outline" onClick={() => onExpand(nodeId)}>
          <Expand aria-hidden /> Expand
        </Button>
        {!isFocus ? (
          <Button size="sm" variant="outline" onClick={() => onFocus(nodeId)}>
            <Crosshair aria-hidden /> Focus
          </Button>
        ) : null}
        {canEdit ? (
          <Button size="sm" variant="outline" onClick={() => onConnect(nodeId)}>
            <Plus aria-hidden /> Connect
          </Button>
        ) : null}
      </div>

      <section aria-labelledby="graph-inspector-rels" className="flex flex-col gap-2">
        <h3 id="graph-inspector-rels" className="text-sm font-semibold">
          Relationships in view
        </h3>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No relationships shown in this view. Expand to load more.</p>
        ) : (
          groups.map(([label, rows]) => (
            <div key={label} role="group" aria-label={label} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{label}</span>
              <ul className="flex flex-col gap-0.5">
                {rows.map((r) => (
                  <li key={r.edge.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={() => onSelect(r.other.id)}
                    >
                      <TypeChip label={r.other.type.label} color={r.other.type.color} />
                      <span className="truncate">{r.other.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>
    </aside>
  )
}
