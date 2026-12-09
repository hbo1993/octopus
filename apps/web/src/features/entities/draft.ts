import type { PropertyDef, PropertyInput, PropertyValue } from "@/api/types"

import { compileProperty } from "./compileSchema"

/**
 * A field draft is a canonical PropertyInput or `null` (Unknown: nothing recorded).
 * Raw UI values are kept in canonical shape: numbers stay strings, dates are {date, precision}.
 */
export type Draft = PropertyInput | null

export const STATE_LABEL = { unknown: "Unknown", empty: "Empty", none: "Not applicable" } as const

export function draftFromServer(pv: PropertyValue | undefined): Draft {
  if (!pv) return null
  if (pv.state === "value") return { state: "value", value: pv.value }
  return { state: pv.state }
}

/** Blank text-like controls mean Unknown, never an empty string or 0. */
export function normalise(draft: Draft): Draft {
  if (draft === null || draft.state !== "value") return draft
  const v = draft.value
  if (typeof v === "string" && v === "") return null
  if (Array.isArray(v) && v.length === 0) return null
  if (v !== null && typeof v === "object" && !Array.isArray(v) && (v as { date?: string }).date === "") return null
  return draft
}

export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** First validation message for a draft, or undefined when valid (Unknown is always valid here). */
export function validateDraft(def: PropertyDef, draft: Draft, stored?: PropertyValue): string | undefined {
  if (draft === null) return undefined
  const existing = stored?.state === "value" ? stored.value : undefined
  const result = compileProperty(def, { existing }).safeParse(draft)
  return result.success ? undefined : result.error.issues[0]?.message
}

/** Mirrors the server: a required property is answered by value, Empty or Not applicable; only Unknown (absent) is missing. */
export function missingRequired(defs: PropertyDef[], properties: Record<string, PropertyValue>): PropertyDef[] {
  return defs.filter((d) => {
    if (!d.required_for_complete) return false
    const pv = properties[d.key]
    return !pv
  })
}

/**
 * Save mode that keeps today's (CP2) behaviour until the explicit draft/active choice lands in the
 * UI (M1.2 Task 5): save active when every required property is answered after the save, else
 * as a draft. The server rejects an active save that leaves a required property unknown.
 */
export function implicitSaveMode(defs: PropertyDef[], draftFor: (def: PropertyDef) => Draft): "active" | "draft" {
  return defs.every((d) => !d.required_for_complete || draftFor(d) !== null) ? "active" : "draft"
}

const QUARTER_STARTS = ["01", "04", "07", "10"]

/** Snap an ISO date to the first day of its period so the value is canonical for the precision. */
export function snapDate(date: string, precision: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m || precision === "day") return date
  const [, y, mo] = m
  if (precision === "month") return `${y}-${mo}-01`
  if (precision === "quarter") return `${y}-${QUARTER_STARTS[Math.floor((Number(mo) - 1) / 3)] ?? "01"}-01`
  if (precision === "year") return `${y}-01-01`
  return date
}
