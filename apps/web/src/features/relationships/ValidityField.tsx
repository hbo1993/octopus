import { useId } from "react"

import { DateRangeRows } from "@/features/entities/DateRangeRows"

import type { ValidityDraft } from "./validity"

/**
 * Business validity input: Start (Date or Unknown) and End (Date, Open-ended or Unknown), built on the property
 * editor's date-range rows. `label` names the group and every control ("Start of …", "End date of …").
 */
export function ValidityField({
  value,
  onChange,
  error,
  label,
  hint,
}: {
  value: ValidityDraft
  onChange: (value: ValidityDraft) => void
  error?: string
  label: string
  hint?: string
}) {
  const uid = useId()
  const hintId = `${uid}-hint`
  const errorId = `${uid}-error`
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined
  const invalid = Boolean(error)
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <DateRangeRows
        from={value.from}
        to={value.to}
        onChange={(from, to) => onChange({ from, to })}
        label={label}
        firstProps={{ "aria-invalid": invalid || undefined, "aria-describedby": describedBy }}
        invalid={invalid}
        describedBy={describedBy}
        onBlur={() => undefined}
      />
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}
