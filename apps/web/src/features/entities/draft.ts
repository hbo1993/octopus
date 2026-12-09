import type { Node, PropertyDef, PropertyInput, PropertyValue } from "@/api/types"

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
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as { date?: string; amount?: string; currency?: string; from?: { date?: string }; to?: { date?: string } }
    if (o.date === "") return null
    // A money control without an amount is Unknown whatever the currency (a single allowed currency is
    // preselected, so a cleared amount must not leave an invalid value behind). A date range with both
    // bounds blank dates is Unknown too.
    if (o.amount === "") return null
    if (o.from?.date === "" && o.to?.date === "") return null
  }
  return draft
}

export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** First validation message for a draft, or undefined when valid (Unknown is always valid here). */
export function validateDraft(def: PropertyDef, draft: Draft, stored?: PropertyValue, memberIds?: readonly string[]): string | undefined {
  if (draft === null) return undefined
  const existing = stored?.state === "value" ? stored.value : undefined
  const result = compileProperty(def, { existing, memberIds }).safeParse(draft)
  return result.success ? undefined : result.error.issues[0]?.message
}

export type SaveMode = "active" | "draft"

/**
 * Status shown on an entity (S01): "Draft" when the user chose Save as draft; "Incomplete (missing: …)"
 * when it was saved active but a required property is Unknown (e.g. a property became required later);
 * null for an active record. `missing` are labels in the server's display order.
 */
export function entityStatus(
  node: Pick<Node, "is_draft" | "saved_as_draft" | "missing_required">,
  defs: PropertyDef[],
): { label: string; missing: string[] } | null {
  if (!node.is_draft) return null
  const missing = node.missing_required.map((key) => defs.find((d) => d.key === key)?.label ?? key)
  if (node.saved_as_draft) return { label: "Draft", missing }
  return { label: missing.length ? `Incomplete (missing: ${missing.join(", ")})` : "Incomplete", missing }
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
