import { useId } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"

import { DOWNGRADE_COPY, isDowngrade, type Distribution } from "./distribution"

/**
 * Distribution default of a type or property definition (ADR-0002). Internal Only is a distribution
 * classification, not access control: copy never says private or restricted. Going from Internal
 * Only back to Standard shows an inline confirmation; the form sends `confirm: true` only once it
 * is ticked.
 */
export function DistributionDefaultField({
  value,
  onChange,
  initial,
  confirmed = false,
  onConfirmedChange,
  error,
  confirmInputId,
}: {
  value: Distribution
  onChange: (value: Distribution) => void
  /** The saved value (edit mode); undefined when creating. */
  initial?: Distribution
  confirmed?: boolean
  onConfirmedChange?: (confirmed: boolean) => void
  /** Client or server message, e.g. when the downgrade was not confirmed. */
  error?: string
  /** Id for the confirmation checkbox, so the form can move focus to it. */
  confirmInputId?: string
}) {
  const uid = useId()
  const hintId = `${uid}-hint`
  const errorId = `${uid}-error`
  const confirmId = confirmInputId ?? `${uid}-confirm`
  const downgrade = isDowngrade(initial, value)
  const choices: { value: Distribution; label: string }[] = [
    { value: "standard", label: "Standard" },
    { value: "internal_only", label: "Internal Only" },
  ]

  return (
    <fieldset className="flex flex-col gap-1.5" aria-describedby={hintId}>
      <legend className="mb-1.5 text-sm font-medium">Distribution default</legend>
      <div className="flex gap-4">
        {choices.map((c) => (
          <label key={c.value} className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name={`${uid}-distribution`}
              value={c.value}
              className="size-4 accent-primary"
              checked={value === c.value}
              onChange={() => {
                onChange(c.value)
                onConfirmedChange?.(false)
              }}
            />
            {c.label}
          </label>
        ))}
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        Applies to new records. Internal Only content is visible to all workspace members and excluded from exports, client
        handovers and templates.
      </p>
      {downgrade ? (
        <Alert>
          <AlertDescription className="flex flex-col gap-2">
            <span>{DOWNGRADE_COPY}</span>
            <label htmlFor={confirmId} className="flex items-center gap-2 text-sm text-foreground">
              <input
                id={confirmId}
                type="checkbox"
                className="size-4 accent-primary"
                checked={confirmed}
                onChange={(e) => onConfirmedChange?.(e.target.checked)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
              />
              Confirm the change to Standard
            </label>
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}
