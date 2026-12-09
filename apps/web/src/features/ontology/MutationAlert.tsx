import { PROBLEM_COPY, errorMessage, isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

export const STALE_SETTINGS_MESSAGE = "These settings changed since you opened them. Reload to see the current values."
const FIELD_SUMMARY = "Some of the information isn't valid. Check the highlighted fields."

/**
 * Server error inside a dialog. A version conflict keeps the user's input and offers a reload.
 * `staleConfirmation`: a 409 confirmation_required the form did not expect (no confirmation is on
 * screen), so the stored values changed underneath; offers the same reload.
 * `onFields`: the located messages are shown on their fields, so the alert keeps a generic summary.
 */
export function MutationAlert({
  error,
  onReload,
  staleConfirmation = false,
  onFields = false,
}: {
  error: unknown
  onReload: () => void
  staleConfirmation?: boolean
  onFields?: boolean
}) {
  if (!error || isApiError(error, "unauthenticated")) return null
  const stale = staleConfirmation && isApiError(error, "confirmation_required")
  const reloadable = stale || isApiError(error, "version_conflict")
  const message = stale
    ? STALE_SETTINGS_MESSAGE
    : onFields && isApiError(error, "validation_failed")
      ? FIELD_SUMMARY
      : onFields && isApiError(error, "confirmation_required")
        ? PROBLEM_COPY.confirmation_required
        : errorMessage(error)
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription className="flex flex-col gap-2">
        <span>{message}</span>
        {reloadable ? (
          <span>
            <Button type="button" size="sm" variant="outline" onClick={onReload}>
              Reload latest
            </Button>
          </span>
        ) : null}
      </AlertDescription>
    </Alert>
  )
}
