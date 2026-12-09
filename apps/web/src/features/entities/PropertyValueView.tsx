import type { PropertyDef, PropertyValue } from "@/api/types"
import { Badge } from "@/components/ui/badge"

import { STATE_LABEL } from "./draft"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function formatDateValue(date: string, precision: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return date
  const [, y, mo, d] = m
  const month = MONTHS[Number(mo) - 1] ?? mo
  if (precision === "year") return y
  if (precision === "quarter") return `Q${Math.floor((Number(mo) - 1) / 3) + 1} ${y}`
  if (precision === "month") return `${month} ${y}`
  return `${Number(d)} ${month} ${y}`
}

function isSafeUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

function OptionBadge({ def, optionKey }: { def: PropertyDef; optionKey: string }) {
  const option = def.options.find((o) => o.key === optionKey)
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{option?.label ?? optionKey}</span>
      {option?.deprecated ? (
        <Badge variant="outline" className="text-muted-foreground">
          Deprecated option
        </Badge>
      ) : null}
    </span>
  )
}

/**
 * Read-only value with the four explicit states (DATA_MODEL §4):
 * Unknown (nothing recorded, muted), Empty (known to have no value), Not applicable, or the value.
 */
export function PropertyValueView({ def, value }: { def: PropertyDef; value: PropertyValue | undefined }) {
  if (!value) return <span className="text-muted-foreground">{STATE_LABEL.unknown}</span>
  if (value.state === "empty") return <span className="italic text-muted-foreground">{STATE_LABEL.empty}</span>
  if (value.state === "none") return <span className="italic text-muted-foreground">{STATE_LABEL.none}</span>

  const v = value.value
  switch (def.datatype) {
    case "boolean":
      return <span>{v === true ? "Yes" : v === false ? "No" : String(v)}</span>
    case "percentage":
      return <span className="tabular">{String(v)}%</span>
    case "number":
      return <span className="tabular">{String(v)}</span>
    case "date": {
      const d = v as { date?: string; precision?: string }
      return <span>{formatDateValue(d.date ?? "", d.precision ?? "day")}</span>
    }
    case "single_select":
      return <OptionBadge def={def} optionKey={String(v)} />
    case "multi_select": {
      const keys = Array.isArray(v) ? (v as string[]) : []
      if (keys.length === 0) return <span className="italic text-muted-foreground">None selected</span>
      return (
        <ul className="flex flex-wrap gap-1.5" aria-label={def.label}>
          {keys.map((k) => (
            <li key={k}>
              <Badge variant="secondary" className="h-auto gap-1.5 py-0.5">
                <OptionBadge def={def} optionKey={k} />
              </Badge>
            </li>
          ))}
        </ul>
      )
    }
    case "url": {
      const url = String(v)
      return isSafeUrl(url) ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
          {url}
        </a>
      ) : (
        <span className="break-all">{url}</span>
      )
    }
    case "long_text":
      return <p className="whitespace-pre-wrap break-words">{String(v)}</p>
    default:
      return <span className="break-words">{String(v)}</span>
  }
}
