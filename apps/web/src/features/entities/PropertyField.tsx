import { Ellipsis } from "lucide-react"
import { useId, useState } from "react"

import type { Member, PropertyDef, PropertyValue } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { CURRENCY_CODES } from "@/lib/currencies"
import { cn } from "@/lib/utils"
import { PERSONAL_DATA_REMINDER } from "@/features/ontology/PropertyDefDialog"

import { normalise, snapDate, STATE_LABEL, type Draft } from "./draft"

const PRECISIONS = [
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
] as const

const NATIVE_SELECT =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30"

interface ControlProps {
  id: string
  def: PropertyDef
  draft: Draft
  onChange: (draft: Draft) => void
  invalid: boolean
  describedBy?: string
  onBlur: () => void
  /** Option key currently stored on the entity, kept selectable even when deprecated. */
  stored: PropertyValue | undefined
  members: MembersState
}

/** Workspace members for the user_ref picker: undefined while loading; `error` when they can't be read. */
export interface MembersState {
  data?: readonly Member[]
  error?: boolean
}

type DateValue = { date: string; precision: string }
type Bound = DateValue | { status: string }
const BLANK_DATE: DateValue = { date: "", precision: "day" }

function isDateBound(bound: Bound | undefined): bound is DateValue {
  return bound !== undefined && "date" in bound
}

/** Date input plus precision select; snaps the date to the start of its period. */
function DateWithPrecision({
  value,
  onChange,
  dateProps,
  precisionLabel,
  describedBy,
}: {
  value: DateValue
  onChange: (value: DateValue) => void
  dateProps: Record<string, unknown>
  precisionLabel: string
  /** Hint and error ids of the field, so every part of a compound control announces the error. */
  describedBy?: string
}) {
  return (
    <>
      <Input
        {...dateProps}
        type="date"
        className="w-44"
        value={value.date}
        onChange={(e) => onChange({ date: snapDate(e.target.value, value.precision), precision: value.precision })}
      />
      <select
        aria-label={precisionLabel}
        aria-describedby={describedBy}
        className={cn(NATIVE_SELECT, "w-32")}
        value={value.precision}
        onChange={(e) => onChange({ date: snapDate(value.date, e.target.value), precision: e.target.value })}
      >
        {PRECISIONS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
    </>
  )
}

/** Names for the member picker; the email is added only where two members share a display name. */
function memberLabels(members: readonly Member[]): Map<string, string> {
  const counts = new Map<string, number>()
  for (const m of members) counts.set(m.display_name, (counts.get(m.display_name) ?? 0) + 1)
  return new Map(members.map((m) => [m.user_id, (counts.get(m.display_name) ?? 0) > 1 ? `${m.display_name} (${m.email})` : m.display_name]))
}

type MoneyValue = { amount?: string; currency?: string }

/** Money amount plus currency. A cleared amount is Unknown (see `normalise`); the chosen currency is kept
 * locally so picking it before typing the amount is not lost, and it is only sent with an amount. */
function MoneyControl({
  def,
  value,
  common,
  invalid,
  describedBy,
  onBlur,
  onChange,
}: {
  def: PropertyDef
  value: MoneyValue | undefined
  common: Record<string, unknown>
  invalid: boolean
  describedBy?: string
  onBlur: () => void
  onChange: (draft: Draft) => void
}) {
  const m = value ?? {}
  const allowed = Array.isArray(def.constraints.currencies) && def.constraints.currencies.length > 0 ? (def.constraints.currencies as string[]) : CURRENCY_CODES
  const [picked, setPicked] = useState("")
  // A single allowed currency is preselected; it is only sent once an amount is entered.
  const currency = m.currency ?? (picked || (allowed.length === 1 ? allowed[0] : ""))
  const set = (amount: string, code: string) => {
    setPicked(code)
    onChange(normalise({ state: "value", value: { amount, currency: code } }))
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        {...common}
        inputMode="decimal"
        autoComplete="off"
        placeholder="1250000.00"
        className="max-w-48 tabular"
        value={m.amount ?? ""}
        onChange={(e) => set(e.target.value, currency)}
      />
      <select
        aria-label={`Currency of ${def.label}`}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={cn(NATIVE_SELECT, "w-28")}
        value={currency}
        onChange={(e) => set(m.amount ?? "", e.target.value)}
        onBlur={onBlur}
      >
        <option value="">Currency</option>
        {allowed.map((code) => (
          <option key={code} value={code}>
            {code}
          </option>
        ))}
      </select>
    </div>
  )
}

/** True when a user_ref field can't offer a picker: members failed to load and no former member is stored. */
function membersUnavailable(def: PropertyDef, stored: PropertyValue | undefined, members: MembersState): boolean {
  const formerStored = stored?.state === "value" && typeof stored.value === "string" && stored.former_member === true
  return def.datatype === "user_ref" && Boolean(members.error) && !formerStored
}

const membersErrorId = (controlId: string) => `${controlId}-members-error`

function rawValue(draft: Draft): unknown {
  return draft?.state === "value" ? draft.value : undefined
}

function Control({ id, def, draft, onChange, invalid, describedBy, onBlur, stored, members }: ControlProps) {
  const common = {
    id,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy,
    onBlur,
  }
  const value = rawValue(draft)
  const setText = (text: string) => onChange(normalise({ state: "value", value: text }))

  switch (def.datatype) {
    case "long_text":
      return <Textarea {...common} rows={4} value={typeof value === "string" ? value : ""} onChange={(e) => setText(e.target.value)} />
    case "number":
    case "percentage":
      return (
        <div className="flex items-center gap-2">
          <Input
            {...common}
            inputMode="decimal"
            autoComplete="off"
            className="max-w-48 tabular"
            value={typeof value === "string" ? value : ""}
            onChange={(e) => setText(e.target.value)}
          />
          {def.datatype === "percentage" ? <span aria-hidden className="text-sm text-muted-foreground">%</span> : null}
        </div>
      )
    case "url":
      return (
        <Input
          {...common}
          inputMode="url"
          autoComplete="off"
          placeholder="https://"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => setText(e.target.value)}
        />
      )
    case "boolean":
      return (
        <div {...common} role="radiogroup" aria-labelledby={`${id}-label`} className="flex gap-4" tabIndex={-1}>
          {[
            { label: "Yes", v: true },
            { label: "No", v: false },
          ].map((o) => (
            <label key={o.label} className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name={id}
                className="size-4 accent-primary"
                checked={value === o.v}
                onChange={() => onChange({ state: "value", value: o.v })}
              />
              {o.label}
            </label>
          ))}
        </div>
      )
    case "date": {
      const d = (value as DateValue | undefined) ?? BLANK_DATE
      return (
        <div className="flex flex-wrap items-center gap-2">
          <DateWithPrecision
            value={{ date: d.date ?? "", precision: d.precision ?? "day" }}
            onChange={(next) => onChange(normalise({ state: "value", value: next }))}
            dateProps={common}
            precisionLabel={`Precision of ${def.label}`}
            describedBy={describedBy}
          />
        </div>
      )
    }
    case "money":
      return (
        <MoneyControl
          def={def}
          value={value as MoneyValue | undefined}
          common={common}
          invalid={invalid}
          describedBy={describedBy}
          onBlur={onBlur}
          onChange={onChange}
        />
      )
    case "date_range": {
      const r = (value as { from?: Bound; to?: Bound } | undefined) ?? {}
      const from: Bound = r.from ?? BLANK_DATE
      const to: Bound = r.to ?? BLANK_DATE
      const set = (nextFrom: Bound, nextTo: Bound) => onChange(normalise({ state: "value", value: { from: nextFrom, to: nextTo } }))
      const kindOf = (b: Bound) => (isDateBound(b) ? "date" : b.status)
      const fromBound = (kind: string): Bound => (kind === "date" ? BLANK_DATE : { status: kind })
      const row = (side: "Start" | "End", bound: Bound, kinds: { value: string; label: string }[], update: (b: Bound) => void, first: boolean) => (
        <div className="flex flex-wrap items-center gap-2">
          <span aria-hidden className="w-9 text-xs text-muted-foreground">
            {side}
          </span>
          <select
            {...(first ? common : { onBlur, "aria-invalid": invalid || undefined, "aria-describedby": describedBy })}
            aria-label={`${side} of ${def.label}`}
            className={cn(NATIVE_SELECT, "w-32")}
            value={kindOf(bound)}
            onChange={(e) => update(fromBound(e.target.value))}
          >
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
          {isDateBound(bound) ? (
            <DateWithPrecision
              value={bound}
              onChange={update}
              dateProps={{
                "aria-label": `${side} date of ${def.label}`,
                "aria-invalid": invalid || undefined,
                "aria-describedby": describedBy,
                onBlur,
              }}
              precisionLabel={`${side} precision of ${def.label}`}
              describedBy={describedBy}
            />
          ) : null}
        </div>
      )
      return (
        <div className="flex flex-col gap-2">
          {row("Start", from, [{ value: "date", label: "Date" }, { value: "unknown", label: "Unknown" }], (b) => set(b, to), true)}
          {row(
            "End",
            to,
            [
              { value: "date", label: "Date" },
              { value: "open", label: "Open-ended" },
              { value: "unknown", label: "Unknown" },
            ],
            (b) => set(from, b),
            false,
          )}
        </div>
      )
    }
    case "user_ref": {
      const current = typeof value === "string" ? value : ""
      const storedId = stored?.state === "value" && typeof stored.value === "string" ? stored.value : null
      const formerStored = storedId !== null && stored?.former_member === true
      if (membersUnavailable(def, stored, members))
        return (
          <p id={membersErrorId(id)} className="text-sm text-destructive">
            Workspace members couldn't be loaded. Reload the page to choose a person.
          </p>
        )
      const list = members.data ?? []
      const labels = memberLabels(list)
      return (
        <div className="flex flex-wrap items-center gap-2">
          <select
            {...common}
            className={cn(NATIVE_SELECT, "max-w-72")}
            disabled={!members.data && !members.error}
            value={current}
            onChange={(e) => onChange(e.target.value === "" ? null : { state: "value", value: e.target.value })}
          >
            <option value="">{members.data || members.error ? "Choose a member…" : "Loading members…"}</option>
            {/* A former member stays as the current value (read-only): it can be kept or replaced, never picked anew. */}
            {formerStored ? <option value={storedId}>Former member (current value)</option> : null}
            {list.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {labels.get(m.user_id)}
              </option>
            ))}
          </select>
          {formerStored && current === storedId ? <Badge variant="outline">Former member</Badge> : null}
        </div>
      )
    }
    case "single_select": {
      const current = typeof value === "string" ? value : ""
      const storedKey = stored?.state === "value" && typeof stored.value === "string" ? stored.value : null
      const options = def.options.filter((o) => !o.deprecated || o.key === storedKey)
      return (
        <select
          {...common}
          className={cn(NATIVE_SELECT, "max-w-72")}
          value={current}
          onChange={(e) => onChange(e.target.value === "" ? null : { state: "value", value: e.target.value })}
        >
          <option value="">Choose…</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
              {o.deprecated ? " (deprecated)" : ""}
            </option>
          ))}
        </select>
      )
    }
    case "multi_select": {
      const chosen = Array.isArray(value) ? (value as string[]) : []
      const storedKeys = stored?.state === "value" && Array.isArray(stored.value) ? (stored.value as string[]) : []
      const options = def.options.filter((o) => !o.deprecated || storedKeys.includes(o.key))
      return (
        <div {...common} role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-x-4 gap-y-1.5" tabIndex={-1}>
          {options.map((o) => (
            <label key={o.key} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={chosen.includes(o.key)}
                onChange={(e) => {
                  const next = e.target.checked ? [...chosen, o.key] : chosen.filter((k) => k !== o.key)
                  onChange(normalise({ state: "value", value: next }))
                }}
              />
              {o.label}
              {o.deprecated ? <span className="text-xs text-muted-foreground">(deprecated)</span> : null}
            </label>
          ))}
        </div>
      )
    }
    default:
      return <Input {...common} value={typeof value === "string" ? value : ""} onChange={(e) => setText(e.target.value)} />
  }
}

/**
 * One editable property. Shows its control for Unknown/value, or a muted state line for Empty/Not applicable.
 * The overflow menu switches explicitly between Unknown, Empty and Not applicable; a blank control is Unknown.
 */
export function PropertyField({
  def,
  draft,
  onChange,
  error,
  showError,
  stored,
  members = {},
  unknownHint = "Unknown: nothing recorded yet.",
}: {
  def: PropertyDef
  draft: Draft
  onChange: (draft: Draft) => void
  /** Client or server message for this field. */
  error?: string
  /** True once the form was submitted; before that errors appear after the field is left. */
  showError: boolean
  stored?: PropertyValue
  /** Line shown while the field is Unknown (the ontology default editor says "No default"). */
  unknownHint?: string
  /** Members for user_ref fields (see useMembers). */
  members?: MembersState
}) {
  const uid = useId()
  const controlId = `${uid}-control`
  const labelId = `${controlId}-label`
  const hintId = `${uid}-hint`
  const errorId = `${uid}-error`
  const [touched, setTouched] = useState(false)
  const visibleError = error && (showError || touched) ? error : undefined
  const state = draft === null ? "unknown" : draft.state
  const showsControl = state === "unknown" || state === "value"
  const showReminder = def.is_personal_data && def.datatype === "long_text"
  const describedBy = [def.description || showReminder ? hintId : null, visibleError ? errorId : null].filter(Boolean).join(" ") || undefined
  // Without members there is no control to label: the group carries the load error instead.
  const noPicker = showsControl && membersUnavailable(def, stored, members)

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={noPicker ? membersErrorId(controlId) : undefined}
      className="flex flex-col gap-1.5 px-4 py-3"
    >
      <div className="flex items-center gap-2">
        <Label id={labelId} htmlFor={showsControl && !noPicker ? controlId : undefined} className="text-sm font-medium">
          {def.label}
        </Label>
        {def.required_for_complete ? <Badge variant="secondary">Required</Badge> : null}
        {def.is_personal_data ? <Badge variant="outline">Personal data</Badge> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" className="ml-auto" aria-label={`Value state of ${def.label}`}>
              <Ellipsis aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!showsControl ? <DropdownMenuItem onSelect={() => onChange(null)}>Enter a value</DropdownMenuItem> : null}
            {!showsControl ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem disabled={state === "unknown"} onSelect={() => onChange(null)}>
              Set unknown
            </DropdownMenuItem>
            <DropdownMenuItem disabled={state === "empty"} onSelect={() => onChange({ state: "empty" })}>
              Set empty
            </DropdownMenuItem>
            <DropdownMenuItem disabled={state === "none"} onSelect={() => onChange({ state: "none" })}>
              Set not applicable
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {showsControl ? (
        <Control
          id={controlId}
          def={def}
          draft={draft}
          onChange={onChange}
          invalid={Boolean(visibleError)}
          describedBy={describedBy}
          onBlur={() => setTouched(true)}
          stored={stored}
          members={members}
        />
      ) : (
        <p className="text-sm italic text-muted-foreground">{state === "empty" ? STATE_LABEL.empty : STATE_LABEL.none}</p>
      )}
      {state === "unknown" && !visibleError ? <p className="text-xs text-muted-foreground">{unknownHint}</p> : null}
      {def.description || showReminder ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {[def.description, showReminder ? PERSONAL_DATA_REMINDER : null].filter(Boolean).join(" ")}
        </p>
      ) : null}
      {visibleError ? (
        <p id={errorId} className="text-xs text-destructive">
          {visibleError}
        </p>
      ) : null}
    </div>
  )
}
