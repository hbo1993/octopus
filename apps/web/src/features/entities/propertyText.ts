import type { PropertyDef } from "@/api/types"
import { formatMoney } from "@/lib/currencies"

import { formatDateValue } from "./dates"

type Bound = { date?: string; precision?: string; status?: string }

function boundText(bound: Bound | undefined, side: "start" | "end"): string {
  if (bound?.status === "open") return "Open-ended"
  if (bound?.status === "unknown" || !bound?.date) return `Unknown ${side}`
  return formatDateValue(bound.date, bound.precision ?? "day")
}

export function propertyText(def: PropertyDef, value: unknown): string {
  switch (def.datatype) {
    case "boolean":
      return value === true ? "Yes" : value === false ? "No" : String(value)
    case "percentage":
      return `${String(value)}%`
    case "date": {
      const bound = value as Bound
      return formatDateValue(bound.date ?? "", bound.precision ?? "day")
    }
    case "money": {
      const money = value as { amount?: string; currency?: string }
      return formatMoney(String(money.amount), String(money.currency))
    }
    case "date_range": {
      const range = value as { from?: Bound; to?: Bound }
      return `${boundText(range.from, "start")} – ${boundText(range.to, "end")}`
    }
    case "single_select":
      return def.options.find((option) => option.key === value)?.label ?? String(value)
    case "multi_select":
      return Array.isArray(value)
        ? value.map((key) => def.options.find((option) => option.key === key)?.label ?? String(key)).join(", ")
        : ""
    case "text_list":
      return Array.isArray(value) ? value.map(String).join("; ") : String(value ?? "")
    default:
      return String(value ?? "")
  }
}
