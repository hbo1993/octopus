import { Link } from "@tanstack/react-router"

import type { DuplicateCandidate } from "@/api/types"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

/**
 * The server's possible-duplicate answer (409 `possible_duplicate`): links to the existing entities and an
 * explicit "Create anyway". `candidates` undefined = still loading the list; the warning is shown regardless.
 */
export function DuplicateWarning({
  workspaceId,
  candidates,
  onCreateAnyway,
  pending = false,
  loadError = false,
}: {
  workspaceId: string
  candidates: DuplicateCandidate[] | undefined
  onCreateAnyway: () => void
  pending?: boolean
  loadError?: boolean
}) {
  return (
    <Alert role="alert">
      <AlertTitle>Possible duplicate</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <span>An active entity of this type already has this name or one of these aliases. Open it to check, or create this one anyway.</span>
        {candidates === undefined ? (
          loadError ? (
            <span>Couldn't load the matching entities.</span>
          ) : (
            <span role="status">Loading matching entities…</span>
          )
        ) : candidates.length > 0 ? (
          <ul className="flex flex-col gap-1">
            {candidates.map((c) => (
              <li key={c.id} className="text-sm">
                <Link
                  to="/w/$workspaceId/entities/$nodeId"
                  params={{ workspaceId, nodeId: c.id }}
                  target="_blank"
                  className="font-medium underline underline-offset-2"
                >
                  {c.display_name}
                </Link>{" "}
                <span className="text-muted-foreground">
                  {c.matched_on === "alias" ? `(alias “${c.matched_term}”)` : `(${c.type.label})`}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <span>
          <Button type="button" size="sm" variant="outline" onClick={onCreateAnyway} disabled={pending}>
            {pending ? "Creating…" : "Create anyway"}
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  )
}
