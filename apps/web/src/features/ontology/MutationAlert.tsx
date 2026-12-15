import { errorMessage, isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

const FIELD_SUMMARY = "Some of the information isn't valid. Check the highlighted fields."

/**
 * Server error inside a dialog. A version conflict keeps the user's input and offers a reload.
 * `onFields`: the located messages are shown on their fields, so the alert keeps a generic summary.
 */
export function MutationAlert({
  error,
  onReload,
  onFields = false,
}: {
  error: unknown
  onReload: () => void
  onFields?: boolean
}) {
  if (!error || isApiError(error, "unauthenticated")) return null
  const reloadable = isApiError(error, "version_conflict")
  const message = onFields && isApiError(error, "validation_failed") ? FIELD_SUMMARY : errorMessage(error)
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
