import { RotateCcw } from "lucide-react"
import { useId, useState, type KeyboardEvent, type ReactNode } from "react"

import { TypeIcon } from "@/components/TypeIcon"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DEFAULT_APPEARANCE,
  NODE_SHAPES,
  isDefaultAppearance,
  isHexColor,
  nodeGeometry,
  shade,
  shapePath,
  type NodeAppearance,
  type NodeShape,
} from "@/graph/appearance"
import { iconInkFor, isNoColor } from "@/graph/iconSet"
import { cn } from "@/lib/utils"

import { NODE_COLOR_PRESETS } from "./datatypes"

/**
 * The node type's look: shape, colour, icon, size, border, fill and labels, with a live preview. Every record of
 * the type takes it; nothing here depends on the type's name.
 */
export function AppearanceEditor({
  label,
  color,
  onColorChange,
  icon,
  iconPicker,
  appearance,
  onAppearanceChange,
}: {
  label: string
  color: string | null
  onColorChange: (color: string | null) => void
  icon: string | null
  /** The existing searchable icon picker (with its own label and errors). */
  iconPicker: ReactNode
  appearance: NodeAppearance
  onAppearanceChange: (appearance: NodeAppearance) => void
}) {
  const set = <K extends keyof NodeAppearance>(key: K, value: NodeAppearance[K]) => onAppearanceChange({ ...appearance, [key]: value })
  return (
    <section aria-labelledby="appearance-heading" className="flex flex-col gap-4 rounded-lg border p-3">
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 id="appearance-heading" className="text-sm font-medium">Appearance</h3>
          <p className="text-xs text-muted-foreground">How every {label.trim() || "record"} looks on the graph. Changes apply to all of them.</p>
          {!isDefaultAppearance(appearance) ? (
            <Button type="button" size="sm" variant="ghost" className="mt-1 w-fit px-2 text-muted-foreground" onClick={() => onAppearanceChange(DEFAULT_APPEARANCE)}>
              <RotateCcw aria-hidden /> Reset shape, size and style
            </Button>
          ) : null}
        </div>
        <NodePreview label={label} color={color} icon={icon} appearance={appearance} />
      </div>

      <ShapePicker value={appearance.shape} onChange={(shape) => set("shape", shape)} />
      <ColorPicker value={color} onChange={onColorChange} />
      {iconPicker}

      <div className="flex flex-col gap-2">
        <Segmented label="Size" value={appearance.size} onChange={(v) => set("size", v)}
          options={[{ value: "small", name: "Small" }, { value: "medium", name: "Medium" }, { value: "large", name: "Large" }]} />
        <Segmented label="Fill" value={appearance.fill} onChange={(v) => set("fill", v)}
          options={[{ value: "solid", name: "Solid" }, { value: "tinted", name: "Tinted" }, { value: "outline", name: "Outline" }]} />
        <Segmented label="Border" value={appearance.border} onChange={(v) => set("border", v)}
          options={[{ value: "solid", name: "Solid" }, { value: "dashed", name: "Dashed" }, { value: "none", name: "None" }]} />
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-[var(--ink)]" checked={appearance.show_label} onChange={(e) => set("show_label", e.target.checked)} />
          Show name
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-[var(--ink)]" checked={appearance.show_secondary_label} onChange={(e) => set("show_secondary_label", e.target.checked)} />
          Show second line
        </label>
      </div>
      {!appearance.show_label ? <p className="-mt-2 text-xs text-muted-foreground">The name still shows on hover and when selected.</p> : null}
    </section>
  )
}

/** The node as the graph draws it: shape, fill, border and icon, with its label underneath. */
export function NodePreview({ label, color, icon, appearance, scale = 2 }: {
  label: string
  color: string | null
  icon: string | null
  appearance: NodeAppearance
  scale?: number
}) {
  const g = nodeGeometry(appearance)
  const w = g.width * scale
  const h = g.height * scale
  const paint = paintFor(color, appearance)
  const stroke = 2.5
  return (
    <figure aria-label={`Preview of ${label.trim() || "a record"}`} className="flex w-36 shrink-0 flex-col items-center gap-1.5 rounded-md bg-background p-3">
      <div className="relative grid place-items-center" style={{ width: w, height: h }}>
        <svg aria-hidden width={w} height={h} viewBox={`${-stroke} ${-stroke} ${w + stroke * 2} ${h + stroke * 2}`} className="absolute inset-0 overflow-visible">
          <path d={shapePath(appearance.shape, w, h)} fill={paint.fill} fillOpacity={paint.fillOpacity}
            stroke={paint.stroke ?? "none"} strokeWidth={paint.stroke ? stroke : 0} strokeDasharray={appearance.border === "dashed" ? "5 4" : undefined} />
        </svg>
        <span className="relative" style={{ color: paint.ink, width: g.iconPx * scale, height: g.iconPx * scale }}>
          <TypeIcon iconKey={icon} className="size-full" />
        </span>
      </div>
      <figcaption className={cn("max-w-full truncate text-center text-xs leading-tight", !appearance.show_label && "opacity-40")}>
        {label.trim() || "Record name"}
        {appearance.show_secondary_label ? <span className="block text-[11px] text-muted-foreground">Second line</span> : null}
      </figcaption>
    </figure>
  )
}

function paintFor(color: string | null, appearance: NodeAppearance) {
  const none = isNoColor(color)
  const base = none ? "var(--bg)" : color ?? "var(--ink)"
  const edge = none || !color ? "var(--fg-muted)" : shade(color)
  const onCanvas = { ink: "var(--fg)" }
  if (appearance.fill === "outline") return { fill: "var(--bg)", fillOpacity: 1, stroke: edge, ...onCanvas }
  if (appearance.fill === "tinted") return { fill: base, fillOpacity: none ? 1 : 0.2, stroke: appearance.border === "none" ? (none ? edge : undefined) : edge, ...onCanvas }
  return {
    fill: base, fillOpacity: 1,
    stroke: appearance.border !== "none" || none ? edge : undefined,
    ink: none ? "var(--fg)" : iconInkFor(color ?? "#1343F0") === "light" ? "#ffffff" : "#111111",
  }
}

function ShapePicker({ value, onChange }: { value: NodeShape; onChange: (shape: NodeShape) => void }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">Shape</legend>
      <div role="radiogroup" aria-label="Shape" className="flex flex-wrap gap-1.5">
        {NODE_SHAPES.map((s, i) => {
          const checked = s.value === value
          const g = nodeGeometry({ shape: s.value, size: "medium" })
          const k = 22 / Math.max(g.width, g.height)
          const w = g.width * k
          const h = g.height * k
          return (
            <button key={s.value} type="button" role="radio" aria-checked={checked} aria-label={s.name} title={s.name}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(s.value)}
              onKeyDown={(e) => roving(e, i, NODE_SHAPES.length, (next) => onChange(NODE_SHAPES[next]!.value))}
              className={cn(
                "grid size-10 place-items-center rounded-md border text-muted-foreground outline-offset-2 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                checked && "border-foreground/40 bg-accent text-foreground",
              )}>
              <svg aria-hidden width={24} height={24} viewBox="-2 -2 26 26">
                <path d={shapePath(s.value, w, h)} transform={`translate(${(22 - w) / 2} ${(22 - h) / 2})`}
                  fill="currentColor" fillOpacity={checked ? 0.25 : 0.1} stroke="currentColor" strokeWidth={1.5} />
              </svg>
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

function ColorPicker({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  const id = useId()
  const custom = value !== null && !NODE_COLOR_PRESETS.some((c) => c.value.toLowerCase() === value.toLowerCase())
  const [draft, setDraft] = useState(custom ? value : "")
  const invalid = draft.trim() !== "" && !isHexColor(draft)
  const commit = (text: string) => {
    if (!isHexColor(text)) return
    const t = text.trim().toLowerCase()
    onChange(t.length === 4 ? `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}` : t)
  }
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">Color</legend>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Color">
          {NODE_COLOR_PRESETS.map((c, i) => {
            const checked = value?.toLowerCase() === c.value.toLowerCase()
            const tabStop = value === null || custom ? i === 0 : checked
            return (
              <button key={c.value} type="button" role="radio" aria-checked={checked} aria-label={c.name} title={c.name}
                tabIndex={tabStop ? 0 : -1}
                onClick={() => { setDraft(""); onChange(checked ? null : c.value) }}
                onKeyDown={(e) => roving(e, i, NODE_COLOR_PRESETS.length, (next) => { setDraft(""); onChange(NODE_COLOR_PRESETS[next]!.value) })}
                className={cn(
                  "size-6 rounded-full border border-black/10 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
                  checked && "ring-2 ring-ring ring-offset-2 ring-offset-background",
                )}
                style={c.value === "none"
                  ? { backgroundColor: "var(--bg)", backgroundImage: "linear-gradient(135deg, transparent 45%, var(--fg-muted) 45%, var(--fg-muted) 55%, transparent 55%)" }
                  : { backgroundColor: c.value }}
              />
            )
          })}
        </div>
        <div className="flex items-center gap-1.5">
          <span aria-hidden className={cn("size-6 rounded-full border border-black/10", custom && "ring-2 ring-ring ring-offset-2 ring-offset-background")}
            style={{ backgroundColor: isHexColor(draft) ? draft : custom ? value! : "transparent" }} />
          <label htmlFor={id} className="sr-only">Custom color (HEX)</label>
          <Input id={id} value={draft} placeholder="#4f46e5" maxLength={7} spellCheck={false}
            className="h-8 w-24 font-mono text-xs" aria-invalid={invalid || undefined}
            onChange={(e) => { setDraft(e.target.value); commit(e.target.value) }} />
        </div>
      </div>
      {invalid ? <p className="text-xs text-destructive">Use a HEX color such as #4f46e5.</p> : null}
    </fieldset>
  )
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: { value: T; name: string }[]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="flex items-center gap-3">
      <legend className="float-left w-14 shrink-0 text-sm font-medium">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex w-64 rounded-md border p-0.5">
        {options.map((o, i) => {
          const checked = o.value === value
          return (
            <button key={o.value} type="button" role="radio" aria-checked={checked} tabIndex={checked ? 0 : -1}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => roving(e, i, options.length, (next) => onChange(options[next]!.value))}
              className={cn(
                "flex-1 rounded-[5px] px-2 py-1 text-xs text-muted-foreground outline-offset-1 focus-visible:outline-2 focus-visible:outline-ring",
                checked && "bg-accent font-medium text-foreground shadow-xs",
              )}>
              {o.name}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}

/** Arrow keys move the choice within a radio group and focus the new option. */
function roving(e: KeyboardEvent<HTMLButtonElement>, index: number, count: number, choose: (next: number) => void) {
  const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0
  if (!delta) return
  e.preventDefault()
  const next = (index + delta + count) % count
  choose(next)
  ;(e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus()
}
