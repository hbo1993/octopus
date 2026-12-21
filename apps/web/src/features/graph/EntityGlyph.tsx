import { NO_COLOR, isNoColor } from "@/graph/iconSet"
import { iconUrl } from "@/graph/cytoscape/elements"
import { shade, shapePath, withDefaults, type NodeAppearance } from "@/graph/appearance"
import { isKnownIcon } from "@/lib/iconLabels"
import { cn } from "@/lib/utils"

/** Width : height of each configured shape inside a square box (wide shapes are wider, never taller). */
const RATIO: Record<NodeAppearance["shape"], number> = {
  circle: 1, square: 1, rounded_square: 1, diamond: 1, triangle: 1.1,
  rectangle: 1.55, rounded_rectangle: 1.55, hexagon: 1.12, ellipse: 1.45,
}

/**
 * A node type's marker as on the graph: its configured shape, colour, fill and border, with the icon centred.
 * Decorative (`aria-hidden`): always pair it with the record's name or type label. Falls back to a circle.
 */
export function EntityGlyph({ color, icon, appearance, size = 46, className }: {
  color: string | null | undefined
  icon: string | null | undefined
  appearance?: Partial<NodeAppearance> | null
  /** Box size in px; the shape fits inside it. */
  size?: number
  className?: string
}) {
  const look = withDefaults(appearance)
  const ratio = RATIO[look.shape] ?? 1
  const w = size
  const h = Math.round(size / ratio)
  const noColor = isNoColor(color)
  const fill = color && !noColor ? color : noColor ? "var(--bg)" : "var(--ink)"
  const plain = noColor || look.fill === "outline"
  const tinted = !noColor && look.fill === "tinted"
  const edge = color && !noColor ? shade(color) : "var(--fg-muted)"
  const stroke = plain || tinted || look.border !== "none" ? edge : "none"
  const strokeWidth = plain ? 1.5 : look.border !== "none" ? 1.5 : tinted ? 1 : 0
  // Pointed shapes keep their icon a little lower, where the shape has the most room.
  const iconY = look.shape === "triangle" ? h * 0.6 : h / 2
  const iconPx = Math.round(size * (look.shape === "triangle" || look.shape === "diamond" ? 0.36 : 0.44))
  // Tinted and outline fills sit on the panel: the icon ink follows the theme, as for "no colour".
  const ink = plain || tinted ? NO_COLOR : (color ?? null)
  const inset = strokeWidth / 2
  return (
    <span aria-hidden className={cn("relative grid shrink-0 place-items-center", className)} style={{ width: size, height: size }}>
      <svg width={w} height={h} viewBox={`${-inset} ${-inset} ${w + strokeWidth} ${h + strokeWidth}`} className="overflow-visible">
        <path d={shapePath(look.shape, w, h)} fill={plain ? "var(--card)" : fill} fillOpacity={tinted ? 0.18 : 1}
          stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={look.border === "dashed" ? "3 2.5" : undefined} />
        {isKnownIcon(icon) ? (
          <image href={iconUrl(icon, ink)} x={w / 2 - iconPx / 2} y={iconY - iconPx / 2} width={iconPx} height={iconPx} />
        ) : null}
      </svg>
    </span>
  )
}
