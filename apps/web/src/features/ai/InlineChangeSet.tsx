import { Link } from "@tanstack/react-router"

import { errorMessage, isApiError } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { useChangeSet, useChangeSetActions, type ChangeSet } from "@/features/changesets/api"
import { ItemDetails, ProposalItemHeading } from "@/features/changesets/ChangeSetsPage"

export function InlineChangeSet({ workspaceId, changeSetId, canApply, onApplied }: {
  workspaceId: string
  changeSetId: string
  canApply: boolean
  onApplied: (proposal: ChangeSet) => void
}) {
  const query = useChangeSet(workspaceId, changeSetId)
  const { apply } = useChangeSetActions(workspaceId)
  const proposal = query.data
  const error = apply.error ?? query.error
  const status = proposal?.status
  const messages = { applied: "Changes applied", rejected: "Changes rejected", undone: "Changes undone" }

  return (
    <>
      {query.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading changes…</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">
        {isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)}
      </p> : null}
      {proposal ? (
        <ul className="grid gap-2">
          {proposal.items.map((item) => (
            <li key={item.id} className="grid gap-2 rounded-md border bg-card p-2">
              <ProposalItemHeading item={item} />
              <ItemDetails workspaceId={workspaceId} proposal={proposal} item={item} compact />
              {item.rationale && proposal.source === "ai_command" && item.action === "create_relationship" ? (
                <p className="text-xs text-muted-foreground">{item.rationale}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {status && status !== "draft" ? <p role="status" className="text-sm font-semibold">{messages[status]}</p> : null}
      <div className="flex flex-wrap gap-2">
        {status === "applied" && proposal?.application?.effects.some((effect) => effect.kind === "task") ? (
          <Button variant="outline" asChild size="sm">
            <Link to="/w/$workspaceId/tasks" params={{ workspaceId }}>Open Tasks</Link>
          </Button>
        ) : null}
        {proposal && status === "draft" && canApply ? (
          <Button size="sm" disabled={apply.isPending} onClick={() => apply.mutate(
            { id: proposal.id, body: { fingerprint: proposal.fingerprint, approve: proposal.items.map((item) => item.id) } },
            { onSuccess: onApplied },
          )}>{apply.isPending ? "Applying…" : "Apply all changes"}</Button>
        ) : null}
        <Button variant="outline" asChild size="sm">
          <Link to="/w/$workspaceId/change-sets" params={{ workspaceId }}
            search={{ proposal: changeSetId }}>Review Change Set</Link>
        </Button>
      </div>
    </>
  )
}
