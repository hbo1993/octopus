import { Link } from "@tanstack/react-router"

import type { Node } from "@/api/types"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

/** What the warning shows for each of the 409's `conflicting_ids`. */
export type DuplicateLink = Pick<Node, "id" | "display_name"> & { type: Pick<Node["type"], "label"> }

/**
 * The server's possible-duplicate answer (409 `possible_duplicate`): links to the entities in its
 * `conflicting_ids` and an explicit "Create anyway". `candidates` undefined = still loading (or none could be
 * loaded, with `loadError`); the warning and "Create anyway" are shown regardless.
 */
export function DuplicateWarning({
  workspaceId,
  candidates,
  onCreateAnyway,
  pending = false,
  loadError = false,
}: {
  workspaceId: string
  candidates: DuplicateLink[] | undefined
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
        ) : (
          <>
            {candidates.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {candidates.map((c) => (
                  <li key={c.id} className="text-sm">
                    <Link
                      to="/w/$workspaceId/entities/$nodeId"
                      params={{ workspaceId, nodeId: c.id }}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium underline underline-offset-2"
                    >
                      {c.display_name} <span className="sr-only">(opens in new tab)</span>
                    </Link>{" "}
                    <span className="text-muted-foreground">({c.type.label})</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {loadError ? <span>Couldn't load all of the matching entities.</span> : null}
          </>
        )}
        <span>
          <Button type="button" size="sm" variant="outline" onClick={onCreateAnyway} disabled={pending}>
            {pending ? "Creating…" : "Create anyway"}
          </Button>
        </span>
      </AlertDescription>
    </Alert>
  )
}
