import { z } from "zod"

import type { PropertyDef } from "@/api/types"
import { MINOR_UNITS } from "@/lib/currencies"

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
const CURRENCY = /^[A-Z]{3}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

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

/** Canonical decimal text, as stored by the server: no leading/trailing zeros, no -0. */
export function canonicalDecimal(value: string): string {
  const negative = value.startsWith("-")
  const [int, frac = ""] = (negative ? value.slice(1) : value).split(".")
  const whole = int.replace(/^0+/, "") || "0"
  const fraction = frac.replace(/0+$/, "")
  const out = fraction ? `${whole}.${fraction}` : whole
  return negative && out !== "0" ? `-${out}` : out
}

/** Exact `value % step === 0` on decimal strings (steps count from zero, as on the server). */
function isMultiple(value: string, step: string): boolean {
  const scale = (v: string, width: number) => {
    const negative = v.startsWith("-")
    const [int, frac = ""] = (negative ? v.slice(1) : v).split(".")
    const n = BigInt(int + frac.padEnd(width, "0"))
    return negative ? -n : n
  }
  const width = Math.max((value.split(".")[1] ?? "").length, (step.split(".")[1] ?? "").length)
  const divisor = scale(step, width)
  return divisor <= 0n || scale(value, width) % divisor === 0n
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((k) => own.includes(k))
}

function issue(ctx: z.RefinementCtx, code: string, message: string) {
  ctx.addIssue({ code: "custom", message, params: { code } })
}

/** A `{date, precision}` value as [iso, precision], or null when malformed (server `_parse_date`). */
function parseDate(value: unknown): [string, string] | null {
  if (!isRecord(value) || !hasExactKeys(value, ["date", "precision"])) return null
  const { date, precision } = value
  if (typeof date !== "string" || typeof precision !== "string" || !(PRECISIONS as readonly string[]).includes(precision)) return null
  return validDate(date, precision) ? [date, precision] : null
}

/** Last day (ISO) of the precision period that starts on `iso`. */
function periodEnd(iso: string, precision: string): string {
  if (precision === "day") return iso
  const year = Number(iso.slice(0, 4))
  const month = precision === "year" ? 12 : Number(iso.slice(5, 7)) + (precision === "quarter" ? 2 : 0)
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`
}

function rangeBound(value: unknown, statuses: string[]): [string, string] | string | null {
  if (isRecord(value) && hasExactKeys(value, ["status"])) {
    return typeof value.status === "string" && statuses.includes(value.status) ? value.status : null
  }
  return parseDate(value)
}

/** Money checks in server order (`_check_money`). */
function moneyIssues(value: unknown, def: PropertyDef, ctx: z.RefinementCtx) {
  if (!isRecord(value) || !hasExactKeys(value, ["amount", "currency"]))
    return issue(ctx, "invalid_type", "Enter an amount and a currency.")
  const { amount, currency } = value
  if (typeof amount !== "string") return issue(ctx, "invalid_type", "Enter the amount as text.")
  if (amount.length > DECIMAL_MAX_CHARS) return issue(ctx, "too_long", "Too many digits.")
  if (!DECIMAL.test(amount)) return issue(ctx, "invalid_format", "Enter an amount such as 1250000.00 (digits and one decimal point).")
  if (typeof currency !== "string") return issue(ctx, "invalid_type", "Choose a currency.")
  const units = CURRENCY.test(currency) ? MINOR_UNITS.get(currency) : undefined
  if (units === undefined) return issue(ctx, "invalid_currency", "Choose an ISO 4217 currency code such as CHF.")
  const allowed = def.constraints.currencies
  if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(currency))
    return issue(ctx, "currency_not_allowed", `Choose one of: ${allowed.join(", ")}.`)
  if ((canonicalDecimal(amount).split(".")[1] ?? "").length > units)
    return issue(ctx, "too_many_decimals", `${currency} allows at most ${units} decimal${units === 1 ? "" : "s"}.`)
  const { min, max } = def.constraints as { min?: unknown; max?: unknown }
  if ((typeof min === "string" && compareDecimal(amount, min) < 0) || (typeof max === "string" && compareDecimal(amount, max) > 0)) {
    const range = [typeof min === "string" ? `at least ${min}` : null, typeof max === "string" ? `at most ${max}` : null].filter(Boolean).join(" and ")
    issue(ctx, "out_of_range", `Enter an amount ${range}.`)
  }
}

/** Date range checks in server order (`_check_date_range`). */
function dateRangeIssues(value: unknown, ctx: z.RefinementCtx) {
  if (!isRecord(value) || !hasExactKeys(value, ["from", "to"])) return issue(ctx, "invalid_type", "Enter a start and an end.")
  const start = rangeBound(value.from, ["unknown"]) // open is allowed only on the end
  const end = rangeBound(value.to, ["open", "unknown"])
  if (start === null || end === null) return issue(ctx, "invalid_bound", "Enter a valid date, Unknown, or (end only) Open.")
  // The first day of the start's period must not be after the last day of the end's period.
  if (Array.isArray(start) && Array.isArray(end) && start[0] > periodEnd(end[0], end[1]))
    issue(ctx, "range_order", "The start must not be after the end.")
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

// C0 controls and lone surrogates are never valid in text; long_text may keep \t \n \r.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f]/
// eslint-disable-next-line no-control-regex
const CONTROL_MULTILINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
const EMPTY_STATE_MESSAGE = "Leave this blank, or set it to Empty from the field menu."

function hasInvalidCharacters(value: string, multiline: boolean): boolean {
  return (multiline ? CONTROL_MULTILINE : CONTROL).test(value) || LONE_SURROGATE.test(value)
}

/** Text checks in server order: invalid_characters, use_empty_state, too_long. */
function textIssues(value: string, ctx: z.RefinementCtx, opts: { multiline: boolean; max: number }) {
  if (hasInvalidCharacters(value, opts.multiline))
    return ctx.addIssue({ code: "custom", message: "Remove control or unsupported characters.", params: { code: "invalid_characters" } })
  if (value.trim() === "") return ctx.addIssue({ code: "custom", message: EMPTY_STATE_MESSAGE, params: { code: "use_empty_state" } })
  if (lengthOf(value) > opts.max)
    ctx.addIssue({ code: "custom", message: `Use at most ${opts.max} characters.`, params: { code: "too_long" } })
}

function validUrl(value: string): boolean {
  if (lengthOf(value) > URL_MAX_CHARS || /\s/.test(value) || !/^https?:\/\//i.test(value)) return false
  if (/^https?:\/\/[^/?#]*@/i.test(value)) return false // userinfo is never accepted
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
function valueSchema(def: PropertyDef, opts: CompileOptions): z.ZodType {
  switch (def.datatype) {
    case "short_text":
    case "long_text": {
      const max = maxLength(def)
      return z.string().superRefine((v, ctx) => textIssues(v, ctx, { multiline: def.datatype === "long_text", max }))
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
          return ctx.addIssue({ code: "custom", message: `Enter a value ${range}.`, params: { code: "out_of_range" } })
        }
        const { step } = def.constraints as { step?: unknown }
        if (typeof step === "string" && DECIMAL.test(step) && !isMultiple(v, step))
          ctx.addIssue({ code: "custom", message: `Enter a multiple of ${step}.`, params: { code: "step_mismatch" } })
      })
    }
    case "money":
      return z.unknown().superRefine((v, ctx) => moneyIssues(v, def, ctx))
    case "date_range":
      return z.unknown().superRefine((v, ctx) => dateRangeIssues(v, ctx))
    case "user_ref":
      return z.unknown().superRefine((v, ctx) => {
        if (typeof v !== "string") return issue(ctx, "invalid_type", "Choose a workspace member.")
        if (!UUID.test(v)) return issue(ctx, "invalid_format", "Choose a workspace member.")
        // Membership is checked only when the caller knows the members; the server always checks it.
        if (opts.memberIds && opts.existing !== v && !opts.memberIds.includes(v))
          issue(ctx, "not_a_member", "This person is no longer a member of the workspace. Choose a current member.")
      })
    case "boolean":
      return z.boolean()
    case "date":
      return z
        .strictObject({ date: z.string(), precision: z.enum(PRECISIONS) })
        .superRefine((v, ctx) => {
          if (!validDate(v.date, v.precision)) return issue(ctx, "invalid_date", "Enter a valid date for the chosen precision.")
          const allowed = def.constraints.precisions
          if (Array.isArray(allowed) && !allowed.includes(v.precision))
            issue(ctx, "precision_not_allowed", `Use one of these precisions: ${allowed.join(", ")}.`)
        })
    case "single_select":
      return z.string().superRefine((v, ctx) => selectIssue(def, v, ctx, opts.existing === v))
    case "text_list":
      return z.array(z.string()).superRefine((items, ctx) => {
        if (items.length === 0) return ctx.addIssue({ code: "custom", message: EMPTY_STATE_MESSAGE, params: { code: "use_empty_state" } })
        if (items.length > 50) return ctx.addIssue({ code: "custom", message: "Keep it to 50 items or fewer.", params: { code: "too_long" } })
        for (const item of items) {
          if (hasInvalidCharacters(item, false)) return ctx.addIssue({ code: "custom", message: "Remove control or unsupported characters.", params: { code: "invalid_characters" } })
          if (item.length > 500) return ctx.addIssue({ code: "custom", message: "Keep each item to 500 characters or fewer.", params: { code: "too_long" } })
        }
      })
    case "multi_select":
      return z.array(z.string()).superRefine((keys, ctx) => {
        if (keys.length === 0) return ctx.addIssue({ code: "custom", message: EMPTY_STATE_MESSAGE, params: { code: "use_empty_state" } })
        if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Each option can be chosen once.", params: { code: "duplicate_option" } })
        const prior = Array.isArray(opts.existing) ? (opts.existing as unknown[]) : []
        for (const key of keys) selectIssue(def, key, ctx, prior.includes(key))
      })
    case "url":
      return z.string().superRefine((v, ctx) => {
        if (hasInvalidCharacters(v, false) && !/\s/.test(v)) return ctx.addIssue({ code: "custom", message: "Remove control or unsupported characters.", params: { code: "invalid_characters" } })
        if (v.trim() === "") return ctx.addIssue({ code: "custom", message: EMPTY_STATE_MESSAGE, params: { code: "use_empty_state" } })
        if (!validUrl(v)) ctx.addIssue({ code: "custom", message: "Enter a web address starting with http:// or https://, without a username or password.", params: { code: "invalid_url" } })
      })
    default:
      return z.never({ message: "This field type isn't supported yet." })
  }
}

/**
 * `existing`: the stored JSON value of the property being edited; lets an unchanged deprecated option
 * or former member pass, as on the server. `memberIds`: current workspace member user IDs; when given,
 * a new user reference must be one of them.
 */
export interface CompileOptions {
  existing?: unknown
  memberIds?: readonly string[]
}

function selectIssue(def: PropertyDef, key: string, ctx: z.RefinementCtx, unchanged: boolean) {
  const option = def.options.find((o) => o.key === key)
  if (!option) ctx.addIssue({ code: "custom", message: "Choose one of the listed options.", params: { code: "unknown_option" } })
  else if (option.deprecated && !unchanged)
    ctx.addIssue({ code: "custom", message: `"${option.label}" is deprecated and can't be chosen again.`, params: { code: "deprecated_option" } })
}

/** Schema for one property write: value / empty / none. */
export function compileProperty(def: PropertyDef, opts: CompileOptions = {}): z.ZodType {
  return z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("value"), value: valueSchema(def, opts) }),
    z.strictObject({ state: z.literal("empty") }),
    z.strictObject({ state: z.literal("none") }),
  ])
}

/**
 * Compile property definitions into an object schema over `{ [key]: PropertyInput }`.
 * `draft`: everything optional (saving incomplete entities is allowed).
 * `complete`: properties with `required_for_complete` must be answered: a value, Empty or Not applicable (only Unknown is missing), as on the server.
 */
export function compileSchema(defs: PropertyDef[], mode: "draft" | "complete"): z.ZodType {
  const shape: Record<string, z.ZodType> = {}
  for (const def of defs) {
    const base = compileProperty(def)
    if (mode === "complete" && def.required_for_complete) {
      shape[def.key] = base
    } else {
      shape[def.key] = base.optional()
    }
  }
  return z.strictObject(shape)
}
