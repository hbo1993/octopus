import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

import { BLANK_DATE, isDateBound, NATIVE_SELECT, PRECISIONS, type Bound, type DateValue } from "./dates"
import { snapDate } from "./draft"

/** Date input plus precision select; snaps the date to the start of its period. */
export function DateWithPrecision({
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

/**
 * Start and End rows of a date range: Start is a date or Unknown; End is a date, Open-ended or Unknown. Unknown is
 * never shown as open-ended or as a date. `firstProps` go on the Start select (it carries the field's control id).
 */
export function DateRangeRows({
  from,
  to,
  onChange,
  label,
  firstProps,
  invalid,
  describedBy,
  onBlur,
}: {
  from: Bound
  to: Bound
  onChange: (from: Bound, to: Bound) => void
  /** Field label used in the accessible names ("Start of …", "End date of …"). */
  label: string
  firstProps: Record<string, unknown>
  invalid: boolean
  describedBy?: string
  onBlur: () => void
}) {
  const kindOf = (b: Bound) => (isDateBound(b) ? "date" : b.status)
  const fromBound = (kind: string): Bound => (kind === "date" ? BLANK_DATE : { status: kind })
  const row = (side: "Start" | "End", bound: Bound, kinds: { value: string; label: string }[], update: (b: Bound) => void, first: boolean) => (
    <div className="flex flex-wrap items-center gap-2">
      <span aria-hidden className="w-9 text-xs text-muted-foreground">
        {side}
      </span>
      <select
        {...(first ? firstProps : { onBlur, "aria-invalid": invalid || undefined, "aria-describedby": describedBy })}
        aria-label={`${side} of ${label}`}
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
            "aria-label": `${side} date of ${label}`,
            "aria-invalid": invalid || undefined,
            "aria-describedby": describedBy,
            onBlur,
          }}
          precisionLabel={`${side} precision of ${label}`}
          describedBy={describedBy}
        />
      ) : null}
    </div>
  )
  return (
    <div className="flex flex-col gap-2">
      {row("Start", from, [{ value: "date", label: "Date" }, { value: "unknown", label: "Unknown" }], (b) => onChange(b, to), true)}
      {row(
        "End",
        to,
        [
          { value: "date", label: "Date" },
          { value: "open", label: "Open-ended" },
          { value: "unknown", label: "Unknown" },
        ],
        (b) => onChange(from, b),
        false,
      )}
    </div>
  )
}
