import { DEFAULT_MAX_LENGTH, canonicalDecimal, compareDecimal, isCanonicalDecimal } from "@/features/entities/compileSchema"

export const PRECISIONS = [
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
] as const
export const MAX_CURRENCIES = 20


/** Form state of the editable constraints (plan decision 4). Numbers stay strings until sent. */
export interface ConstraintDraft {
  max_length: string
  min: string
  max: string
  step: string
  currencies: string[]
  precisions: string[]
}

export type ConstraintField = keyof ConstraintDraft
/** Messages per constraint; `_` is a whole-object message (e.g. "can only be loosened"). */
export type ConstraintErrors = Partial<Record<ConstraintField | "_", string>>

const FIELDS_BY_DATATYPE: Record<string, readonly ConstraintField[]> = {
  short_text: ["max_length"],
  long_text: ["max_length"],
  number: ["min", "max", "step"],
  percentage: ["min", "max", "step"],
  money: ["currencies", "min", "max"],
  date: ["precisions"],
}

export function constraintFields(datatype: string): readonly ConstraintField[] {
  return FIELDS_BY_DATATYPE[datatype] ?? []
}

export function emptyConstraintDraft(): ConstraintDraft {
  return { max_length: "", min: "", max: "", step: "", currencies: [], precisions: PRECISIONS.map((p) => p.value) }
}

/** Form state from a stored constraints object. */
export function constraintDraftFrom(constraints: Record<string, unknown> | null | undefined): ConstraintDraft {
  const c = constraints ?? {}
  const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "")
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])
  const empty = emptyConstraintDraft()
  return {
    max_length: text(c.max_length),
    min: text(c.min),
    max: text(c.max),
    step: text(c.step),
    currencies: list(c.currencies),
    precisions: Array.isArray(c.precisions) ? list(c.precisions) : empty.precisions,
  }
}

/**
 * Constraints to send for `datatype`, in the server's canonical form (decimals canonical, currencies
 * sorted, all precisions = absent), plus inline messages. The server re-validates everything.
 */
export function buildConstraints(datatype: string, draft: ConstraintDraft): { constraints: Record<string, unknown>; errors: ConstraintErrors } {
  const fields = constraintFields(datatype)
  const out: Record<string, unknown> = {}
  const errors: ConstraintErrors = {}
  if (fields.includes("max_length")) {
    const raw = draft.max_length.trim()
    const limit = DEFAULT_MAX_LENGTH[datatype as keyof typeof DEFAULT_MAX_LENGTH]
    if (raw !== "") {
      const n = /^[0-9]{1,6}$/.test(raw) ? Number(raw) : NaN
      if (!Number.isInteger(n) || n < 1 || n > limit) errors.max_length = `Enter a whole number from 1 to ${limit.toLocaleString("en")}.`
      else out.max_length = n
    }
  }
  for (const name of ["min", "max", "step"] as const) {
    if (!fields.includes(name)) continue
    const raw = draft[name].trim()
    if (raw === "") continue
    if (!isCanonicalDecimal(raw)) {
      errors[name] = "Enter a number such as 10 or 2.5 (digits and one decimal point)."
      continue
    }
    const value = canonicalDecimal(raw)
    if (datatype === "percentage" && (compareDecimal(value, "0") < 0 || compareDecimal(value, "100") > 0))
      errors[name] = "Enter a value from 0 to 100."
    else if (name === "step" && compareDecimal(value, "0") <= 0) errors.step = "The step must be greater than 0."
    else out[name] = value
  }
  if (typeof out.min === "string" && typeof out.max === "string" && compareDecimal(out.min, out.max) > 0) {
    errors.min = "The minimum must not be greater than the maximum."
    delete out.min
  }
  if (fields.includes("currencies") && draft.currencies.length > 0) {
    if (draft.currencies.length > MAX_CURRENCIES) errors.currencies = `Allow at most ${MAX_CURRENCIES} currencies.`
    else out.currencies = [...draft.currencies].sort()
  }
  if (fields.includes("precisions")) {
    const chosen = PRECISIONS.map((p) => p.value).filter((p) => draft.precisions.includes(p))
    if (chosen.length === 0) errors.precisions = "Allow at least one precision."
    else if (chosen.length < PRECISIONS.length) out.precisions = chosen
  }
  return { constraints: out, errors }
}

/** Order-insensitive comparison of two constraint objects (keys sorted; arrays compared as stored). */
export function sameConstraints(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const stable = (o: Record<string, unknown>) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
  return stable(a) === stable(b)
}
