import { errorMessage, isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

/** Server error inside a dialog. A version conflict keeps the user's input and offers a reload. */
export function MutationAlert({ error, onReload }: { error: unknown; onReload: () => void }) {
  if (!error || isApiError(error, "unauthenticated")) return null
  const conflict = isApiError(error, "version_conflict")
  return (
    <Alert variant="destructive" role="alert">
      <AlertDescription className="flex flex-col gap-2">
        <span>{errorMessage(error)}</span>
        {conflict ? (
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
