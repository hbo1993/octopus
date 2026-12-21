import type { components } from "@/api/schema"
import { formatDateValue, isDateBound, type Bound } from "@/features/entities/dates"

/** Business validity (ADR-0003): `from` is dated or unknown; `to` is dated, open or unknown. Unknown ≠ open. */
export type Validity = components["schemas"]["Validity"]

export const UNKNOWN_OPEN: Validity = { from: { status: "unknown" }, to: { status: "open" } }

function boundText(bound: Bound): string {
  if (isDateBound(bound)) return formatDateValue(bound.date, bound.precision)
  return bound.status === "open" ? "open" : "Unknown"
}

export function formatValidity(validity: Validity): string {
  return `${boundText(validity.from)} → ${boundText(validity.to)}`
}

/** Editable form state: bounds may be a date still being typed (empty string). */
export interface ValidityDraft {
  from: Bound
  to: Bound
}

export function draftOf(validity: Validity | null | undefined): ValidityDraft {
  const v = validity ?? UNKNOWN_OPEN
  return { from: { ...v.from }, to: { ...v.to } }
}

function sameBound(a: Bound, b: Bound): boolean {
  if (isDateBound(a) || isDateBound(b)) return isDateBound(a) && isDateBound(b) && a.date === b.date && a.precision === b.precision
  return a.status === b.status
}

export function sameValidity(a: ValidityDraft, b: ValidityDraft): boolean {
  return sameBound(a.from, b.from) && sameBound(a.to, b.to)
}

/** Client check before sending; the server re-validates (`invalid_date`, `range_order`). */
export function validityProblem(v: ValidityDraft): string | undefined {
  if ((isDateBound(v.from) && !v.from.date) || (isDateBound(v.to) && !v.to.date)) return "Enter a date, or choose Unknown."
  if (isDateBound(v.from) && isDateBound(v.to) && v.from.date > periodEnd(v.to.date, v.to.precision)) return "The start must not be after the end."
  return undefined
}

/** The API shape of a draft that passed `validityProblem`. */
export function toValidity(v: ValidityDraft): Validity {
  return v as Validity
}

/** Last day (ISO) of the precision period starting at `date`. */
export function periodEnd(date: string, precision: string): string {
  const [y, m] = date.split("-").map(Number)
  if (precision === "day") return date
  const month = precision === "month" ? m : precision === "quarter" ? m + 2 : 12
  const last = new Date(Date.UTC(y, month, 0)).getUTCDate()
  return `${y}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`
}

/** Today's UTC date as YYYY-MM-DD: the server decides "ended" on the UTC date, so the default end agrees. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

/** Today in the user's own time zone as YYYY-MM-DD: the default date of a new event. */
export function localTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
}

export const VALIDITY_CODE_COPY: Record<string, string> = {
  invalid_date: "Enter a valid date for the chosen precision.",
  invalid_bound: "Choose a date, Unknown or (for the end) Open-ended.",
  range_order: "The start must not be after the end.",
  not_temporal: "This property doesn't carry dates.",
  validity_without_value: "Enter a value before giving it dates.",
}
