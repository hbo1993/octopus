import { ScrollText } from "lucide-react"

import { isApiError } from "@/api/problem"
import type { Member } from "@/api/types"
import { EmptyState, ErrorState, NotFoundState, RedirectingState, TableSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDateTime, shortId } from "@/lib/format"

import { AdminOnlyState } from "./AdminsNotice"
import { useAuditEvents, useMembers } from "./api"

function IdList({ ids }: { ids: string[] }) {
  if (ids.length === 0) return <span className="text-fg-faint">—</span>
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map((id) => (
        <code key={id} title={id} className="rounded-sm bg-surface-2 px-1 font-mono text-[11px]">
          {shortId(id)}
        </code>
      ))}
    </span>
  )
}

/** Audit log: rows hold IDs and field keys only (as stored); actor names resolved live from current members. */
export function AuditPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const isAdmin = workspace.data?.role === "admin"
  const members = useMembers(workspaceId)
  const audit = useAuditEvents(workspaceId, { enabled: isAdmin })

  if (isApiError(audit.error, "unauthenticated")) return <RedirectingState />
  if (isApiError(audit.error, "not_found")) return <NotFoundState />
  if (workspace.data && !isAdmin) return <AdminOnlyState members={members.data} />
  if (isApiError(audit.error, "forbidden_action")) return <AdminOnlyState members={members.data} />

  const byId = new Map<string, Member>((members.data ?? []).map((m) => [m.user_id, m]))
  const items = audit.data?.pages.flatMap((page) => page.items) ?? []

  let body
  if (audit.error) body = <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
  else if (audit.isPending) body = <TableSkeleton rows={6} label="Loading audit events" />
  else if (items.length === 0)
    body = (
      <EmptyState icon={ScrollText} title="No audit events yet">
        Every change made in this workspace will be listed here.
      </EmptyState>
    )
  else
    body = (
      <>
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-48">When</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Operation</TableHead>
                <TableHead>Targets</TableHead>
                <TableHead>Fields</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((event) => {
                const actor = byId.get(event.actor_id)
                return (
                  <TableRow key={event.id}>
                    <TableCell className="tabular text-muted-foreground">
                      <time dateTime={event.occurred_at}>{formatDateTime(event.occurred_at)}</time>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span>
                          {actor ? (
                            actor.display_name || actor.email
                          ) : (
                            <code title={event.actor_id} className="font-mono text-xs">
                              {shortId(event.actor_id)}
                            </code>
                          )}
                        </span>
                        <span className="text-[11px] text-muted-foreground">{event.actor_kind}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <code className="font-mono text-xs">{event.command}</code>
                    </TableCell>
                    <TableCell>
                      <IdList ids={event.target_ids} />
                    </TableCell>
                    <TableCell>
                      {event.field_keys.length > 0 ? (
                        <span className="font-mono text-xs">{event.field_keys.join(", ")}</span>
                      ) : (
                        <span className="text-fg-faint">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
        {audit.hasNextPage ? (
          <div>
            <Button variant="outline" size="sm" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
              {audit.isFetchingNextPage ? "Loading…" : "Load older events"}
            </Button>
          </div>
        ) : null}
      </>
    )

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-faint">Admin</p>
        <h1 className="text-xl font-semibold tracking-tight">Audit log</h1>
        <p className="text-sm text-muted-foreground">
          Immutable record of changes. Entries store IDs and field keys only, never values or reasons.
        </p>
      </header>
      {body}
    </div>
  )
}
