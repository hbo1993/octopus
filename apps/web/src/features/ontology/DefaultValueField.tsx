import { useId } from "react"

import type { PropertyDef } from "@/api/types"
import type { Draft } from "@/features/entities/draft"
import { PropertyField } from "@/features/entities/PropertyField"

import { isSelectType, valueDefaultAllowed } from "./datatypes"

const LABEL = "Default value"
const HINT = "Prefills the create form only. It is never applied to existing records."
const NO_DEFAULT = "No default: new records start Unknown."

function restrictedNote(def: PropertyDef): string {
  if (def.datatype === "user_ref") return "A workspace user default can only be Empty or Not applicable."
  if (isSelectType(def.datatype)) return "Save the property with its options first, then choose a default option."
  return "Value defaults for this data type become available with its form control."
}

/**
 * Default value editor (plan decision 3). Where the entity form supports the datatype it is the same
 * PropertyField widget, so Unknown (= no default), Empty and Not applicable work as on entities.
 * Otherwise only no default, Empty or Not applicable can be chosen.
 */
export function DefaultValueField({
  def,
  value,
  onChange,
  error,
  showError,
}: {
  /** The definition as currently edited (datatype, options, valid constraints). */
  def: PropertyDef
  value: Draft
  onChange: (value: Draft) => void
  error?: string
  showError: boolean
}) {
  const uid = useId()
  if (valueDefaultAllowed(def)) {
    return (
      <div className="-mx-4 rounded-lg">
        <PropertyField
          def={{ ...def, label: LABEL, required_for_complete: false, is_personal_data: false, description: HINT }}
          draft={value}
          onChange={onChange}
          error={error}
          showError={showError}
          unknownHint={NO_DEFAULT}
        />
      </div>
    )
  }

  const labelId = `${uid}-label`
  const noteId = `${uid}-note`
  const errorId = `${uid}-error`
  const current = value === null ? "unset" : value.state === "value" ? "keep" : value.state
  const choices: { value: string; label: string; draft: Draft }[] = [
    { value: "unset", label: "No default", draft: null },
    { value: "empty", label: "Empty", draft: { state: "empty" } },
    { value: "none", label: "Not applicable", draft: { state: "none" } },
  ]
  // A value default stored before this editor supported it is kept unless the admin replaces it.
  if (value?.state === "value") choices.push({ value: "keep", label: "Keep the current default", draft: value })

  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-sm font-medium leading-none">
        {LABEL}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={[noteId, error && showError ? errorId : null].filter(Boolean).join(" ")}
        className="flex flex-wrap gap-4"
      >
        {choices.map((c) => (
          <label key={c.value} className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={`${uid}-default`}
              value={c.value}
              className="size-4 accent-primary"
              checked={current === c.value}
              onChange={() => onChange(c.draft)}
            />
            {c.label}
          </label>
        ))}
      </div>
      <p id={noteId} className="text-xs text-muted-foreground">
        {restrictedNote(def)} {HINT}
      </p>
      {error && showError ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
