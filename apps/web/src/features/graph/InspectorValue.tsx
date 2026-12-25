import { Calendar, CircleUserRound, ExternalLink } from "lucide-react"

import type { Member, PropertyDef, PropertyValue } from "@/api/types"
import { STATE_LABEL } from "@/features/entities/draft"
import { propertyText } from "@/features/entities/propertyText"
import { PropertyValueView } from "@/features/entities/PropertyValueView"
import { isSafeUrl } from "@/lib/url"
import { cn } from "@/lib/utils"

const TAG = "inline-flex max-w-full items-center rounded-[5px] bg-muted px-1.5 py-px text-xs leading-5 font-medium text-foreground/85 ring-1 ring-inset ring-border/60"

function OptionTag({ def, optionKey }: { def: PropertyDef; optionKey: string }) {
  const option = def.options.find((o) => o.key === optionKey)
  return (
    <span className={TAG}>
      <span className="truncate">{option?.label ?? optionKey}</span>
      {option?.deprecated ? <span className="ml-1 font-normal text-muted-foreground">(deprecated option)</span> : null}
    </span>
  )
}

/** A missing value: a muted em dash on screen, its meaning (such as "Unknown") for screen readers. */
export function MissingValue({ label }: { label: string }) {
  return (
    <span className="text-fg-faint">
      <span aria-hidden>—</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

/**
 * A property value formatted by its data type for the inspector. A missing value is a dash; Empty and Not applicable keep their
 * distinct wording (DATA_MODEL §4) through the entity page's view, as do member references.
 */
export function InspectorValue({ def, value, members }: {
  def: PropertyDef
  value: PropertyValue | undefined
  members?: readonly Member[]
}) {
  // Nothing recorded: a quiet dash (still "Unknown" to screen readers). Explicit Empty / Not applicable keep their words.
  if (!value) return <MissingValue label={STATE_LABEL.unknown} />
  if (value.state !== "value") return <span className="text-fg-faint"><PropertyValueView def={def} value={value} members={members} /></span>
  const v = value.value
  switch (def.datatype) {
    case "date":
    case "date_range":
      return (
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <Calendar aria-hidden className="size-3.5 shrink-0 text-fg-faint" />
          {propertyText(def, v)}
        </span>
      )
    case "number":
    case "percentage":
    case "money":
      return <span className="tabular-nums">{propertyText(def, v)}</span>
    case "boolean":
      return (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", v === true ? "bg-primary" : "bg-fg-faint/50")} />
          {propertyText(def, v)}
        </span>
      )
    case "single_select":
      return <OptionTag def={def} optionKey={String(v)} />
    case "text_list": {
      const items = Array.isArray(v) ? (v as unknown[]).map(String) : []
      return (
        <ul className="list-disc space-y-0.5 pl-4" aria-label={def.label}>
          {items.map((item, i) => <li key={i} className="break-words">{item}</li>)}
        </ul>
      )
    }
    case "multi_select": {
      const keys = Array.isArray(v) ? (v as string[]) : []
      if (keys.length === 0) return <span className="italic text-fg-faint">None selected</span>
      return (
        <ul className="flex flex-wrap gap-1" aria-label={def.label}>
          {keys.map((k) => <li key={k} className="max-w-full"><OptionTag def={def} optionKey={k} /></li>)}
        </ul>
      )
    }
    case "url": {
      const url = String(v)
      if (!isSafeUrl(url)) return <span className="break-all">{url}</span>
      return (
        <a href={url} target="_blank" rel="noopener noreferrer" title={url}
          className="group/link inline-flex max-w-full items-center gap-1 rounded-sm font-medium text-ink-text underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
          <span className="truncate">{url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
          <ExternalLink aria-hidden className="size-3 shrink-0 opacity-60 group-hover/link:opacity-100" />
        </a>
      )
    }
    case "user_ref":
      return (
        <span className="inline-flex items-center gap-1.5">
          <CircleUserRound aria-hidden className="size-3.5 shrink-0 text-fg-faint" />
          <PropertyValueView def={def} value={value} members={members} />
        </span>
      )
    case "long_text":
      return <p className="whitespace-pre-wrap break-words leading-relaxed">{String(v)}</p>
    default:
      return <span className="break-words">{String(v)}</span>
  }
}
