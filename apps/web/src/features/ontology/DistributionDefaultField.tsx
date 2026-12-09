import { useId } from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

import { DOWNGRADE_COPY, DOWNGRADE_REASON_MAX, isDowngrade, type Distribution } from "./distribution"

/**
 * Distribution default of a type or property definition (ADR-0002). Internal Only is a distribution
 * classification, not access control: copy never says private or restricted. Going from Internal
 * Only back to Standard shows an inline confirmation and a required reason (SEC04, ADR-0002); the
 * form sends `confirm: true` and `reason` only once both are given. The reason is kept in a
 * governance record and every administrator is notified; it never goes into the audit log.
 */
export function DistributionDefaultField({
  value,
  onChange,
  initial,
  confirmed = false,
  onConfirmedChange,
  error,
  confirmInputId,
  reason = "",
  onReasonChange,
  reasonError,
  reasonInputId,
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
  /** Reason for the downgrade (required with the confirmation). */
  reason?: string
  onReasonChange?: (reason: string) => void
  /** Client or server message for the reason. */
  reasonError?: string
  /** Id for the reason textarea, so the form can move focus to it. */
  reasonInputId?: string
}) {
  const uid = useId()
  const hintId = `${uid}-hint`
  const errorId = `${uid}-error`
  const confirmId = confirmInputId ?? `${uid}-confirm`
  const reasonId = reasonInputId ?? `${uid}-reason`
  const reasonHintId = `${uid}-reason-hint`
  const reasonErrorId = `${uid}-reason-error`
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
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={reasonId} className="text-foreground">
                Reason
              </Label>
              <Textarea
                id={reasonId}
                value={reason}
                rows={2}
                maxLength={DOWNGRADE_REASON_MAX}
                onChange={(e) => onReasonChange?.(e.target.value)}
                aria-required
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={[reasonHintId, reasonError ? reasonErrorId : null].filter(Boolean).join(" ")}
              />
              <span id={reasonHintId} className="text-xs text-muted-foreground">
                Required. All administrators are notified. Kept in the governance record, not in the audit log.
              </span>
              {reasonError ? (
                <p id={reasonErrorId} className="text-xs text-destructive">
                  {reasonError}
                </p>
              ) : null}
            </div>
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
