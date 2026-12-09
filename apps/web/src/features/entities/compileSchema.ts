import { z } from "zod"

import type { PropertyDef } from "@/api/types"

/**
 * Client-side validation compiled from property definitions. UX only: the server is authoritative
 * and its 422 `loc`s are mapped onto the same fields. Canonical encodings follow DATA_MODEL §4.
 * Numbers stay strings end to end; nothing here ever calls Number()/parseFloat().
 */

export const DEFAULT_MAX_LENGTH = { short_text: 500, long_text: 20000 } as const
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/
const DECIMAL_MAX_CHARS = 40
const URL_MAX_CHARS = 2048
const PRECISIONS = ["day", "month", "quarter", "year"] as const

function lengthOf(value: string) {
  return [...value].length // code points, matching the server
}

/** Exact decimal comparison on canonical decimal strings (no floats). Returns -1, 0 or 1. */
export function compareDecimal(a: string, b: string): number {
  const split = (v: string) => {
    const negative = v.startsWith("-")
    const [int, frac = ""] = (negative ? v.slice(1) : v).split(".")
    return { negative, int: int.replace(/^0+(?=.)/, ""), frac: frac.replace(/0+$/, "") }
  }
  const x = split(a)
  const y = split(b)
  const zero = (p: ReturnType<typeof split>) => p.int === "0" && p.frac === ""
  const sx = zero(x) ? 0 : x.negative ? -1 : 1
  const sy = zero(y) ? 0 : y.negative ? -1 : 1
  if (sx !== sy) return sx < sy ? -1 : 1
  if (sx === 0) return 0
  const width = Math.max(x.frac.length, y.frac.length)
  const dx = BigInt(x.int + x.frac.padEnd(width, "0"))
  const dy = BigInt(y.int + y.frac.padEnd(width, "0"))
  const magnitude = dx === dy ? 0 : dx < dy ? -1 : 1
  return sx === 1 ? magnitude : -magnitude
}

export function isCanonicalDecimal(value: string): boolean {
  return value.length <= DECIMAL_MAX_CHARS && DECIMAL.test(value)
}

function validDate(iso: string, precision: string): boolean {
  const m = DATE.exec(iso)
  if (!m) return false
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (month < 1 || month > 12 || day < 1) return false
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day > lastDay) return false
  if (precision !== "day" && day !== 1) return false
  if (precision === "quarter" && ![1, 4, 7, 10].includes(month)) return false
  if (precision === "year" && month !== 1) return false
  return true
}

function validUrl(value: string): boolean {
  if (lengthOf(value) > URL_MAX_CHARS || /\s/.test(value) || !/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== ""
  } catch {
    return false
  }
}

function maxLength(def: PropertyDef): number {
  const configured = def.constraints.max_length
  if (typeof configured === "number") return configured
  return def.datatype === "long_text" ? DEFAULT_MAX_LENGTH.long_text : DEFAULT_MAX_LENGTH.short_text
}

/** Schema for the `value` of one property (the `state: "value"` payload). */
function valueSchema(def: PropertyDef): z.ZodType {
  switch (def.datatype) {
    case "short_text":
    case "long_text": {
      const max = maxLength(def)
      return z.string().refine((v) => lengthOf(v) <= max, { message: `Use at most ${max} characters.`, params: { code: "too_long" } })
    }
    case "number":
    case "percentage": {
      const { min, max } = def.constraints as { min?: unknown; max?: unknown }
      return z.string().superRefine((v, ctx) => {
        if (v.length > DECIMAL_MAX_CHARS) return ctx.addIssue({ code: "custom", message: "Too many digits.", params: { code: "too_long" } })
        if (!DECIMAL.test(v))
          return ctx.addIssue({ code: "custom", message: "Enter a number such as 12.5 (digits and one decimal point).", params: { code: "invalid_format" } })
        const pct = def.datatype === "percentage"
        const tighter = (bound: string | null, other: unknown, pick: 1 | -1) =>
          typeof other === "string" && (bound === null || compareDecimal(other, bound) === pick) ? other : bound
        const loBound = tighter(pct ? "0" : null, min, 1)
        const hiBound = tighter(pct ? "100" : null, max, -1)
        if ((loBound !== null && compareDecimal(v, loBound) < 0) || (hiBound !== null && compareDecimal(v, hiBound) > 0)) {
          const range = [loBound !== null ? `at least ${loBound}` : null, hiBound !== null ? `at most ${hiBound}` : null].filter(Boolean).join(" and ")
          ctx.addIssue({ code: "custom", message: `Enter a value ${range}.`, params: { code: "out_of_range" } })
        }
      })
    }
    case "boolean":
      return z.boolean()
    case "date":
      return z
        .strictObject({ date: z.string(), precision: z.enum(PRECISIONS) })
        .refine((v) => validDate(v.date, v.precision), { message: "Enter a valid date for the chosen precision.", params: { code: "invalid_date" } })
    case "single_select":
      return z.string().superRefine((v, ctx) => selectIssue(def, v, ctx))
    case "multi_select":
      return z.array(z.string()).superRefine((keys, ctx) => {
        if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Each option can be chosen once.", params: { code: "duplicate_option" } })
        for (const key of keys) selectIssue(def, key, ctx)
      })
    case "url":
      return z.string().refine(validUrl, { message: "Enter a web address starting with http:// or https://.", params: { code: "invalid_url" } })
    default:
      return z.never({ message: "This field type isn't supported yet." })
  }
}

function selectIssue(def: PropertyDef, key: string, ctx: z.RefinementCtx) {
  const option = def.options.find((o) => o.key === key)
  if (!option) ctx.addIssue({ code: "custom", message: "Choose one of the listed options.", params: { code: "unknown_option" } })
  else if (option.deprecated)
    ctx.addIssue({ code: "custom", message: `"${option.label}" is deprecated and can't be chosen again.`, params: { code: "deprecated_option" } })
}

/** Schema for one property write: value / empty / none. */
export function compileProperty(def: PropertyDef): z.ZodType {
  return z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("value"), value: valueSchema(def) }),
    z.strictObject({ state: z.literal("empty") }),
    z.strictObject({ state: z.literal("none") }),
  ])
}

/**
 * Compile property definitions into an object schema over `{ [key]: PropertyInput }`.
 * `draft`: everything optional (saving incomplete entities is allowed).
 * `complete`: properties with `required_for_complete` must carry a value or an explicit Not applicable.
 */
export function compileSchema(defs: PropertyDef[], mode: "draft" | "complete"): z.ZodType {
  const shape: Record<string, z.ZodType> = {}
  for (const def of defs) {
    const base = compileProperty(def)
    if (mode === "complete" && def.required_for_complete) {
      shape[def.key] = base.refine((v) => (v as { state: string }).state !== "empty", {
        message: "This field is required.",
        params: { code: "required" },
      })
    } else {
      shape[def.key] = base.optional()
    }
  }
  return z.strictObject(shape)
}
