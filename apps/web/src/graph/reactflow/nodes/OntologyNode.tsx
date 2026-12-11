import { Handle, Position, useConnection, type NodeProps } from "@xyflow/react"
import { createElement, memo, useContext } from "react"

import type { CanvasClaimMark, CanvasNodeShape } from "../../types"
import { CONNECT_ALL_HANDLE, CONNECT_HANDLE, NODE_SIZE, SOURCE_HANDLE, TARGET_HANDLE, type OntologyNode as OntologyNodeType } from "../elements"
import { iconInk, ontologyIcon } from "../icons"
import { NodeInteractionContext } from "../interaction"

const S = NODE_SIZE
const SHAPES: Record<CanvasNodeShape, string> = {
  ellipse: "",
  rectangle: "M3 3H33V33H3Z",
  "round-rectangle": "M10 3H26A7 7 0 0 1 33 10V26A7 7 0 0 1 26 33H10A7 7 0 0 1 3 26V10A7 7 0 0 1 10 3Z",
  diamond: "M18 1L35 18L18 35L1 18Z",
  triangle: "M18 2L35 33H1Z",
  hexagon: "M9.5 3H26.5L35 18L26.5 33H9.5L1 18Z",
  octagon: "M11.5 2H24.5L34 11.5V24.5L24.5 34H11.5L2 24.5V11.5Z",
}

/** Compact ClaimMarks (UI_DESIGN §1.3): glyph + short label; Internal Only is ⊘, never a padlock. */
const CLAIM: Record<CanvasClaimMark, { glyph: string; text: string }> = {
  pending: { glyph: "", text: "Pending" },
  disputed: { glyph: "⚠", text: "Disputed" },
  internal: { glyph: "⊘", text: "Internal only" },
}

function OntologyNodeView({ id, data }: NodeProps<OntologyNodeType>) {
  const interaction = useContext(NodeInteractionContext)
  // Re-renders only when a connection drag starts or ends (the selector returns a stable string/null).
  const dragFrom = useConnection((c) => (c.inProgress ? c.fromNode.id : null))
  const invalidTarget = dragFrom !== null && dragFrom !== id && !interaction.canConnect(dragFrom, id)
  const Icon = ontologyIcon(data.iconKey)
  const fill = data.color ?? "var(--ink)"
  const path = SHAPES[data.shape]
  const claim = data.claim ? CLAIM[data.claim] : null

  return (
    <div
      className="on-node"
      data-testid={`rf-node-${id}`}
      data-shape={data.shape}
      data-claim={data.claim}
      data-draft={data.draft || undefined}
      data-pinned={data.pinned || undefined}
      data-selected={data.selected || undefined}
      data-active={data.active || undefined}
      data-overlay={data.overlay ?? undefined}
      data-halo={data.halo || undefined}
      data-invalid={invalidTarget || undefined}
    >
      <svg className="on-shape" width={S} height={S} viewBox={`0 0 ${S} ${S}`} aria-hidden="true">
        {path ? <path d={path} fill={fill} /> : <circle cx={S / 2} cy={S / 2} r={16} fill={fill} />}
        {/* Inline SVG icon from the bundled set (no image sources needed under the CSP). */}
        {Icon ? createElement(Icon, { x: 9, y: 9, width: 18, height: 18, color: iconInk(data.color), strokeWidth: 2 }) : null}
      </svg>
      <div className="on-label" dir="auto">
        {data.badges.length ? (
          <span className="on-badges" aria-label={`Badges ${data.badges.join(" ")}`}>
            {data.badges.join(" ")}
          </span>
        ) : null}
        {claim ? (
          <span className="on-claim" data-claim={data.claim} title={claim.text}>
            {claim.glyph ? <span aria-hidden="true">{claim.glyph}</span> : null}
            <span className={claim.glyph ? "sr-only" : undefined}>{claim.text}</span>
          </span>
        ) : null}
        <span className="on-name">{data.label}</span>
        {data.secondaryLabel ? <span className="on-secondary" dir="auto">{data.secondaryLabel}</span> : null}
      </div>
      {/* Centred handles: edges run centre to centre; the target handle accepts drops anywhere near the node. */}
      <Handle id={SOURCE_HANDLE} type="source" position={Position.Top} isConnectable={false} className="on-handle-centre" />
      <Handle id={TARGET_HANDLE} type="target" position={Position.Top} isConnectableStart={false} isConnectableEnd={interaction.connect} className="on-handle-centre" />
      {interaction.connect ? (
        interaction.connectMode ? (
          // Connect mode: the whole node starts a connection (like the Cytoscape draw mode).
          <Handle id={CONNECT_ALL_HANDLE} type="source" position={Position.Top} className="on-handle-all" aria-label="Drag to connect" />
        ) : (
          <Handle id={CONNECT_HANDLE} type="source" position={Position.Right} className="on-handle-dot" aria-label="Drag to connect" />
        )
      ) : null}
    </div>
  )
}

export const OntologyNode = memo(OntologyNodeView)
