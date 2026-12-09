import { Ellipsis } from "lucide-react"
import { useId, useState } from "react"

import type { PropertyDef, PropertyValue } from "@/api/types"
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
}

function rawValue(draft: Draft): unknown {
  return draft?.state === "value" ? draft.value : undefined
}

function Control({ id, def, draft, onChange, invalid, describedBy, onBlur, stored }: ControlProps) {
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
      const d = (value as { date?: string; precision?: string } | undefined) ?? { date: "", precision: "day" }
      const precision = d.precision ?? "day"
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            {...common}
            type="date"
            className="w-44"
            value={d.date ?? ""}
            onChange={(e) =>
              onChange(normalise({ state: "value", value: { date: snapDate(e.target.value, precision), precision } }))
            }
          />
          <select
            aria-label={`Precision of ${def.label}`}
            className={cn(NATIVE_SELECT, "w-32")}
            value={precision}
            onChange={(e) =>
              onChange(
                normalise({
                  state: "value",
                  value: { date: snapDate(d.date ?? "", e.target.value), precision: e.target.value },
                }),
              )
            }
          >
            {PRECISIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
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

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center gap-2">
        <Label id={labelId} htmlFor={showsControl ? controlId : undefined} className="text-sm font-medium">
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
