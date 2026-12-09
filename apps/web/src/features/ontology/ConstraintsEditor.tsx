import { X } from "lucide-react"
import { useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DEFAULT_MAX_LENGTH } from "@/features/entities/compileSchema"
import { CURRENCY_CODES } from "@/lib/currencies"
import { cn } from "@/lib/utils"

import { MAX_CURRENCIES, PRECISIONS, constraintFields, type ConstraintDraft, type ConstraintErrors, type ConstraintField } from "./constraints"

const NATIVE_SELECT =
  "h-8 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  ) : null
}

function DecimalInput({
  label,
  name,
  value,
  onChange,
  error,
  hint,
  suffix,
}: {
  label: string
  name: string
  value: string
  onChange: (value: string) => void
  error?: string
  hint?: string
  suffix?: string
}) {
  const uid = useId()
  const ids = { input: `${uid}-${name}`, hint: `${uid}-hint`, error: `${uid}-error` }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={ids.input}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={ids.input}
          inputMode="decimal"
          autoComplete="off"
          className="w-32 tabular"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hint ? ids.hint : null, error ? ids.error : null].filter(Boolean).join(" ") || undefined}
        />
        {suffix ? (
          <span aria-hidden className="text-sm text-muted-foreground">
            {suffix}
          </span>
        ) : null}
      </div>
      {hint ? (
        <p id={ids.hint} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      <FieldError id={ids.error} message={error} />
    </div>
  )
}

function CurrencyAllowlist({
  value,
  onChange,
  error,
}: {
  value: string[]
  onChange: (value: string[]) => void
  error?: string
}) {
  const uid = useId()
  const [pick, setPick] = useState("")
  const ids = { select: `${uid}-currency`, hint: `${uid}-hint`, error: `${uid}-error` }
  const full = value.length >= MAX_CURRENCIES
  const add = () => {
    if (!pick || value.includes(pick) || full) return
    onChange([...value, pick])
    setPick("")
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={ids.select}>Add currency</Label>
      <div className="flex items-center gap-2">
        <select
          id={ids.select}
          className={cn(NATIVE_SELECT, "w-32")}
          value={pick}
          disabled={full}
          onChange={(e) => setPick(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[ids.hint, error ? ids.error : null].filter(Boolean).join(" ")}
        >
          <option value="">Choose…</option>
          {CURRENCY_CODES.filter((code) => !value.includes(code)).map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
        <Button type="button" size="sm" variant="outline" onClick={add} disabled={!pick || full}>
          Add
        </Button>
      </div>
      <p id={ids.hint} className="text-xs text-muted-foreground">
        {value.length === 0
          ? "Any currency is allowed. Add codes to restrict the choice."
          : `Allowed currencies (${value.length} of at most ${MAX_CURRENCIES}).`}
      </p>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Allowed currencies">
          {value.map((code) => (
            <li key={code} className="flex items-center gap-1 rounded-md border bg-card py-0.5 pl-2 pr-0.5 font-mono text-xs">
              {code}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${code}`}
                onClick={() => onChange(value.filter((c) => c !== code))}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <FieldError id={ids.error} message={error} />
    </div>
  )
}

/**
 * Datatype-specific constraints (plan decision 4): max length for text, min/max/step for number and
 * percentage, a currency allowlist plus min/max for money, allowed precisions for dates. Renders
 * nothing for datatypes without editable constraints.
 */
export function ConstraintsEditor({
  datatype,
  value,
  onChange,
  errors,
  editing = false,
}: {
  datatype: string
  value: ConstraintDraft
  onChange: (value: ConstraintDraft) => void
  errors: ConstraintErrors
  /** Existing definitions may only loosen their constraints. */
  editing?: boolean
}) {
  const uid = useId()
  const fields = constraintFields(datatype)
  if (fields.length === 0) return null
  const set = <K extends ConstraintField>(key: K, next: ConstraintDraft[K]) => onChange({ ...value, [key]: next })
  const lengthId = `${uid}-max-length`
  const lengthErrorId = `${uid}-max-length-error`
  const lengthHintId = `${uid}-max-length-hint`
  const precisionsErrorId = `${uid}-precisions-error`
  const generalId = `${uid}-general`
  const percent = datatype === "percentage" ? "%" : undefined

  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border p-3" aria-describedby={errors._ ? generalId : undefined}>
      <legend className="px-1 text-sm font-medium">Constraints (optional)</legend>
      {editing ? (
        <p className="-mt-1 text-xs text-muted-foreground">On an existing property, constraints can only be loosened.</p>
      ) : null}

      {fields.includes("max_length") ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={lengthId}>Maximum length</Label>
          <Input
            id={lengthId}
            inputMode="numeric"
            autoComplete="off"
            className="w-32 tabular"
            value={value.max_length}
            placeholder={DEFAULT_MAX_LENGTH[datatype as keyof typeof DEFAULT_MAX_LENGTH]?.toString()}
            onChange={(e) => set("max_length", e.target.value)}
            aria-invalid={errors.max_length || errors._ ? true : undefined}
            aria-describedby={[lengthHintId, errors.max_length ? lengthErrorId : null].filter(Boolean).join(" ")}
          />
          <p id={lengthHintId} className="text-xs text-muted-foreground">
            Characters. Leave blank for the default limit.
          </p>
          <FieldError id={lengthErrorId} message={errors.max_length} />
        </div>
      ) : null}

      {fields.includes("currencies") ? (
        <CurrencyAllowlist value={value.currencies} onChange={(next) => set("currencies", next)} error={errors.currencies} />
      ) : null}

      {fields.includes("min") ? (
        <div className="flex flex-wrap gap-4">
          <DecimalInput label="Minimum" name="min" value={value.min} onChange={(v) => set("min", v)} error={errors.min} suffix={percent} />
          <DecimalInput label="Maximum" name="max" value={value.max} onChange={(v) => set("max", v)} error={errors.max} suffix={percent} />
          {fields.includes("step") ? (
            <DecimalInput
              label="Step"
              name="step"
              value={value.step}
              onChange={(v) => set("step", v)}
              error={errors.step}
              hint="Values must be a multiple of the step, counted from zero."
              suffix={percent}
            />
          ) : null}
        </div>
      ) : null}

      {fields.includes("precisions") ? (
        <fieldset className="flex flex-col gap-1.5" aria-describedby={errors.precisions ? precisionsErrorId : undefined}>
          <legend className="mb-1.5 text-sm font-medium">Allowed precisions</legend>
          <div className="flex flex-wrap gap-4">
            {PRECISIONS.map((p) => (
              <label key={p.value} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={value.precisions.includes(p.value)}
                  onChange={(e) =>
                    set(
                      "precisions",
                      e.target.checked ? [...value.precisions, p.value] : value.precisions.filter((x) => x !== p.value),
                    )
                  }
                />
                {p.label}
              </label>
            ))}
          </div>
          <FieldError id={precisionsErrorId} message={errors.precisions} />
        </fieldset>
      ) : null}

      <FieldError id={generalId} message={errors._} />
    </fieldset>
  )
}
