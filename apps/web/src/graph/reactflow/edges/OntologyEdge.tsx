import { EdgeLabelRenderer, type EdgeProps } from "@xyflow/react"
import { memo, useContext, useState, type CSSProperties } from "react"

import { edgeGeometry } from "../edgeGeometry"
import type { OntologyEdge as OntologyEdgeType } from "../elements"
import { EdgeGlyphClickContext } from "../interaction"

/**
 * Ontology edge: straight (or fanned when parallel), trimmed to the node outlines, arrowhead unless
 * symmetric, label on hover/selection/keyboard focus/overlay, ⬡ glyph for collapsed associations.
 * Colours come from CSS tokens (reactflow.css), so theme switches never re-render.
 */
function OntologyEdgeView({ id, sourceX, sourceY, targetX, targetY, data, selected }: EdgeProps<OntologyEdgeType>) {
  const [hover, setHover] = useState(false)
  const onGlyphClick = useContext(EdgeGlyphClickContext)
  if (!data) return null
  const geo = edgeGeometry(sourceX, sourceY, targetX, targetY, data)
  const association = data.association
  const emphasised = selected || data.active || data.overlay === "highlight" || data.overlay === "path"
  const showLabel = hover || emphasised
  return (
    <g
      className="oe-edge"
      data-testid={`rf-edge-${id}`}
      data-selected={selected || undefined}
      data-active={data.active || undefined}
      data-overlay={data.overlay ?? undefined}
      data-halo={data.halo || undefined}
      data-association={association ? true : undefined}
      data-claim={association?.claim}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {data.halo ? <path className="oe-halo" d={geo.path} /> : null}
      {/* Type colour as a custom property, so selection/active/path styles (CSS) still win over it. */}
      <path className="oe-line" d={geo.path} style={association?.color ? ({ "--oe-assoc": association.color } as CSSProperties) : undefined} />
      {geo.arrow ? <path className="oe-arrow" data-testid={`rf-edge-arrow-${id}`} d={geo.arrow} /> : null}
      {/* Wide transparent hit area, as React Flow's BaseEdge does. */}
      <path className="oe-hit react-flow__edge-interaction" d={geo.path} />
      {association || showLabel ? (
        <EdgeLabelRenderer>
          <div
            className="oe-label nodrag nopan"
            data-association={association ? true : undefined}
            data-overlay={data.overlay ?? undefined}
            // Positioned in flow coordinates; React sets the transform through the CSSOM (CSP-safe, no inline style text).
            style={{ transform: `translate(-50%, -50%) translate(${geo.labelX}px, ${geo.labelY}px)` }}
          >
            {association ? (
              <span className="oe-glyph" aria-hidden="true" onClick={(event) => onGlyphClick(id, event)}>
                {association.glyph}
              </span>
            ) : null}
            {showLabel ? <span className="oe-text">{data.label}</span> : null}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </g>
  )
}

export const OntologyEdge = memo(OntologyEdgeView)
