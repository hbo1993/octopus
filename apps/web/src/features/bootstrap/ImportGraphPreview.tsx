import cytoscape from "cytoscape"
import { useEffect, useMemo, useRef } from "react"

import { COLOR_PRESETS } from "@/features/ontology/datatypes"
import { readCanvasTheme } from "@/graph/cytoscape/style"

export type PreviewRecord = { key: string; name: string; type_label: string; status: string }
export type PreviewLink = { source_key: string; target_key: string; label: string }

/** Colour per node type, in the order types first appear. */
function typeColors(records: PreviewRecord[]): Map<string, string> {
  const colors = new Map<string, string>()
  for (const record of records) {
    if (!colors.has(record.type_label)) {
      colors.set(record.type_label, COLOR_PRESETS[colors.size % COLOR_PRESETS.length].value)
    }
  }
  return colors
}

/** What the import would add, before anything is written: records and the links between them. */
export function ImportGraphPreview({ records, links }: { records: PreviewRecord[]; links: PreviewLink[] }) {
  const container = useRef<HTMLDivElement>(null)
  const colors = useMemo(() => typeColors(records), [records])
  const shown = useMemo(() => {
    const keys = new Set(records.map((r) => r.key))
    return links.filter((l) => keys.has(l.source_key) && keys.has(l.target_key))
  }, [records, links])

  useEffect(() => {
    if (!container.current) return
    const theme = readCanvasTheme()
    const cy = cytoscape({
      container: container.current,
      elements: [
        ...records.map((r) => ({
          data: { id: r.key, label: r.name, color: colors.get(r.type_label) ?? theme.accent, status: r.status },
        })),
        ...shown.map((l, index) => ({
          data: { id: `link-${index}`, source: l.source_key, target: l.target_key, label: l.label },
        })),
      ],
      style: [
        {
          selector: "node",
          style: {
            "background-color": "data(color)",
            label: "data(label)",
            color: theme.fg,
            "font-family": theme.font,
            "font-size": 10,
            "text-valign": "bottom",
            "text-margin-y": 4,
            "text-wrap": "ellipsis",
            "text-max-width": "110px",
            width: 18,
            height: 18,
            "border-width": 2,
            "border-color": theme.surface,
          },
        },
        // Already in the graph: hollow. Waiting for an answer: dashed outline.
        { selector: 'node[status = "existing"]', style: { "background-opacity": 0.15, "border-color": "data(color)" } },
        { selector: 'node[status = "waiting"]', style: { "border-style": "dashed", "border-color": theme.fgMuted } },
        {
          selector: "edge",
          style: {
            width: 1.2,
            "line-color": theme.fgMuted,
            "target-arrow-color": theme.fgMuted,
            "target-arrow-shape": "triangle",
            "arrow-scale": 0.7,
            "curve-style": "bezier",
            label: "data(label)",
            "font-size": 8,
            color: theme.fgMuted,
            "text-rotation": "autorotate",
            "text-background-color": theme.surface,
            "text-background-opacity": 1,
          },
        },
      ],
      layout: {
        name: "cose", animate: false, padding: 40, randomize: true, numIter: 2500,
        nodeDimensionsIncludeLabels: true, nodeRepulsion: () => 400000, idealEdgeLength: () => 140,
        nodeOverlap: 40, componentSpacing: 120, gravity: 0.2,
      },
      // A few records should not fill the frame at a huge zoom.
      minZoom: 0.2,
      maxZoom: 1.2,
      boxSelectionEnabled: false,
      autounselectify: true,
    })
    return () => cy.destroy()
  }, [records, shown, colors])

  return (
    <div className="grid gap-2">
      <div ref={container} role="img" className="h-[480px] w-full rounded-lg border bg-card"
        aria-label={`Preview of ${records.length} records and ${shown.length} links. The table below lists them.`} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Node types">
        {[...colors].map(([label, color]) => (
          <li key={label} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
            {label}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-full border-2 border-muted-foreground bg-transparent" />
          Already in the graph
        </li>
      </ul>
    </div>
  )
}
