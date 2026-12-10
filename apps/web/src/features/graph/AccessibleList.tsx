import { cn } from "@/lib/utils"

import { groupByLabel, incidentEdges, type GraphView } from "./view"

/**
 * DOM alternative to the canvas (⌥L): each node in view → its relationship labels from its point of
 * view → neighbours. Uses the page's selection model, so choosing an item selects it on the canvas too.
 */
export function AccessibleList({
  view,
  focusId,
  selection,
  onSelect,
  onOpen,
  onOpenRelationship,
}: {
  view: GraphView
  focusId: string
  selection: string[]
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  /** Opens the relationship panel (the same one as clicking the edge on the canvas). */
  onOpenRelationship: (id: string) => void
}) {
  const ordered = [...view.nodes.values()].sort((a, b) =>
    a.id === focusId ? -1 : b.id === focusId ? 1 : a.depth - b.depth || a.display_name.localeCompare(b.display_name),
  )
  const selected = new Set(selection)
  const itemClass = (id: string) =>
    cn(
      "rounded px-1.5 py-0.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
      selected.has(id) && "bg-ink-soft font-semibold",
    )

  return (
    <section aria-labelledby="graph-list-heading" className="max-h-72 overflow-y-auto border-t bg-card px-4 py-3">
      <h2 id="graph-list-heading" className="mb-2 text-sm font-semibold">
        Accessible list <span className="font-normal text-muted-foreground">({view.nodes.size} entities)</span>
      </h2>
      <ul aria-label="Entities in view" className="flex flex-col gap-3 text-sm">
        {ordered.map((node) => {
          const groups = groupByLabel(incidentEdges(view, node.id))
          return (
            <li key={node.id}>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={itemClass(node.id)} aria-pressed={selected.has(node.id)} onClick={() => onSelect(node.id)}>
                  {node.display_name}
                </button>
                <span className="text-xs text-muted-foreground">
                  {node.type.label}
                  {node.id === focusId ? " · focus" : ""}
                  {node.is_draft ? " · incomplete" : ""}
                </span>
                <button
                  type="button"
                  className="text-xs text-ink-text underline-offset-2 hover:underline"
                  aria-label={`Details for ${node.display_name}`}
                  onClick={() => onOpen(node.id)}
                >
                  Details
                </button>
              </div>
              {groups.length > 0 ? (
                <ul aria-label={`Relationships of ${node.display_name}`} className="mt-1 ml-4 flex flex-col gap-1 border-l pl-3">
                  {groups.map(([label, rows]) => (
                    <li key={label}>
                      <span className="text-muted-foreground">{label}</span>
                      <ul aria-label={`${node.display_name} ${label}`} className="ml-3 flex flex-wrap gap-x-2">
                        {rows.map((r) => (
                          <li key={r.edge.id} className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              className={itemClass(r.other.id)}
                              aria-label={`${node.display_name} ${label} ${r.other.display_name}`}
                              onClick={() => onSelect(r.other.id)}
                            >
                              {r.other.display_name}
                            </button>
                            <button
                              type="button"
                              className="rounded px-1 text-xs text-ink-text underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                              aria-label={`Relationship details: ${node.display_name} ${label} ${r.other.display_name}`}
                              onClick={() => onOpenRelationship(r.edge.id)}
                            >
                              details
                            </button>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
