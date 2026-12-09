/** Date values with precision (the M1.2 `date` / `date_range` shape, reused by business validity). */

export const PRECISIONS = [
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
] as const

export const NATIVE_SELECT =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30"

export type DateValue = { date: string; precision: string }
export type Bound = DateValue | { status: string }
export const BLANK_DATE: DateValue = { date: "", precision: "day" }

export function isDateBound(bound: Bound | undefined): bound is DateValue {
  return bound !== undefined && "date" in bound
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "15 Mar 2026", "Mar 2026", "Q1 2026" or "2026" for an ISO date at the given precision. */
export function formatDateValue(date: string, precision: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return date
  const [, y, mo, d] = m
  const month = MONTHS[Number(mo) - 1] ?? mo
  if (precision === "year") return y
  if (precision === "quarter") return `Q${Math.floor((Number(mo) - 1) / 3) + 1} ${y}`
  if (precision === "month") return `${month} ${y}`
  return `${Number(d)} ${month} ${y}`
}
