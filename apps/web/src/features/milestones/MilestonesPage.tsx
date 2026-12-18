import { Link } from "@tanstack/react-router"
import { Flag } from "lucide-react"
import { useId, useState } from "react"

import type { components } from "@/api/schema"
import { EmptyState, ErrorState, PageSkeleton } from "@/components/states/States"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Page, PageHeader } from "@/components/layout/Page"
import { formatDateValue } from "@/features/entities/dates"
import { formatDate } from "@/lib/format"

import { useMilestones } from "./api"
import { MILESTONE_STATUSES, milestoneStatusLabel, milestoneStatusTone, type MilestoneStatus } from "./status"

type Row = components["schemas"]["MilestoneRow"]
type Sort = "target" | "status" | "name"

const day = (value: string | null | undefined) => (value ? formatDateValue(value, "day") : "—")
const statusOrder = (status: MilestoneStatus) => MILESTONE_STATUSES.findIndex((s) => s.key === status)

function sorted(rows: Row[], sort: Sort): Row[] {
  // The server already returns target-date order (undated last, then name).
  if (sort === "target") return rows
  const out = [...rows]
  if (sort === "name") out.sort((a, b) => a.display_name.localeCompare(b.display_name))
  else out.sort((a, b) => statusOrder(a.milestone_status) - statusOrder(b.milestone_status))
  return out
}

export function StatusBadge({ status }: { status: MilestoneStatus }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${milestoneStatusTone(status)}`}>
      {milestoneStatusLabel(status)}
    </span>
  )
}

function Progress({ row }: { row: Row }) {
  const total = row.confirmed_events + row.planned_events
  if (!total) return <span className="text-muted-foreground">No linked events</span>
  return (
    <span className="tabular-nums">
      {row.confirmed_events} confirmed · {row.planned_events} planned
    </span>
  )
}

export function MilestonesPage({ workspaceId }: { workspaceId: string }) {
  const milestones = useMilestones(workspaceId)
  const [sort, setSort] = useState<Sort>("target")
  const sortId = useId()
  if (milestones.isPending) return <PageSkeleton />
  if (milestones.isError) return <ErrorState error={milestones.error} onRetry={() => void milestones.refetch()} />
  const rows = sorted(milestones.data.items, sort)

  return (
    <Page>
      <PageHeader title="Milestones" description="A milestone is a goal of the engagement with a target date and an owner, such as a signed contract or a go-live. Link events to it to follow progress; only a person changes its status."
        actions={rows.length ? (
          <label htmlFor={sortId} className="flex items-center gap-2 text-sm">
            Sort by
            <select id={sortId} className="h-8 rounded-md border bg-background px-2 text-sm" value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="target">Target date</option>
              <option value="status">Status</option>
              <option value="name">Name</option>
            </select>
          </label>
        ) : null} />
      {rows.length ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Milestone</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Target date</TableHead>
              <TableHead>Owner</TableHead>
              <TableHead>Progress</TableHead>
              <TableHead>Next date</TableHead>
              <TableHead>Open dependencies</TableHead>
              <TableHead>Status changed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-medium">
                  <Link className="underline underline-offset-2" to="/w/$workspaceId/graph" params={{ workspaceId }}
                    search={{ focus: row.id }}>
                    {row.display_name}
                  </Link>
                </TableCell>
                <TableCell><StatusBadge status={row.milestone_status} /></TableCell>
                <TableCell className="tabular-nums">{day(row.target_date)}</TableCell>
                <TableCell>{row.owner?.display_name ?? <span className="text-muted-foreground">No owner</span>}</TableCell>
                <TableCell><Progress row={row} /></TableCell>
                <TableCell className="tabular-nums">{day(row.next_date)}</TableCell>
                <TableCell>
                  {row.open_dependencies.length ? (
                    <ul className="text-sm">
                      {row.open_dependencies.map((d) => (
                        <li key={d.id}>{d.display_name} <span className="text-muted-foreground">({milestoneStatusLabel(d.milestone_status).toLowerCase()})</span></li>
                      ))}
                    </ul>
                  ) : <span className="text-muted-foreground">None</span>}
                </TableCell>
                <TableCell className="text-sm">
                  {row.status_changed_at ? (
                    <>
                      {formatDate(row.status_changed_at)}
                      {row.status_changed_by ? <span className="text-muted-foreground"> by {row.status_changed_by.display_name}</span> : null}
                    </>
                  ) : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <EmptyState icon={Flag} title="No milestones yet">
          Create a record of a milestone type from the graph or the Entities page. An administrator can mark a node type as a milestone type.
        </EmptyState>
      )}
    </Page>
  )
}
