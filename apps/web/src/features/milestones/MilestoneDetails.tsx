import { TriangleAlert } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { Input } from "@/components/ui/input"
import { useUpdateNode } from "@/features/entities/api"
import { formatDateValue } from "@/features/entities/dates"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDate } from "@/lib/format"

import { StatusBadge } from "./MilestonesPage"
import { MILESTONE_STATUSES, type MilestoneStatus } from "./status"

/**
 * A milestone's status, target date and last status change. Editors set the status by hand (linked
 * events never change it) through the same node update as any other edit; viewers read it. Achieving
 * it while a milestone it depends on is open still saves, with a warning.
 */
export function MilestoneDetails({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const id = useId()
  const workspace = useWorkspace(workspaceId)
  const update = useUpdateNode(workspaceId)
  const [target, setTarget] = useState(node.starts_on ?? "")
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const status = node.milestone_status ?? "not_started"
  const mode = node.saved_as_draft ? "draft" : "active"
  const open = status === "achieved" ? (node.open_dependencies ?? []) : []

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3 id={`${id}-title`} className="text-sm font-semibold">Milestone</h3>
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <label htmlFor={`${id}-status`} className="text-xs text-muted-foreground">Status</label>
            <select id={`${id}-status`} className="h-8 rounded-md border bg-background px-2 text-sm" value={status}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ node, body: { milestone_status: e.target.value as MilestoneStatus, mode } })}>
              {MILESTONE_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
          <div className="grid gap-1">
            <label htmlFor={`${id}-target`} className="text-xs text-muted-foreground">Target date</label>
            <Input id={`${id}-target`} type="date" className="h-8 w-40" value={target} disabled={update.isPending}
              onChange={(e) => setTarget(e.target.value)}
              onBlur={() => { if (target && target !== node.starts_on) update.mutate({ node, body: { starts_on: target, mode } }) }} />
          </div>
        </div>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <StatusBadge status={status} />
          <span>Target {node.starts_on ? formatDateValue(node.starts_on, "day") : "not set"}</span>
        </p>
      )}
      {node.milestone_status_changed_at ? (
        <p className="text-xs text-muted-foreground">
          Status set {formatDate(node.milestone_status_changed_at)}
          {node.milestone_status_changed_by ? ` by ${node.milestone_status_changed_by.display_name}` : ""}. Linked events never change it.
        </p>
      ) : null}
      {open.length ? (
        <div role="status" className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          <p>
            Marked achieved while it depends on{" "}
            {open.map((d) => d.display_name).join(", ")}, which {open.length === 1 ? "is" : "are"} not achieved yet.
          </p>
        </div>
      ) : null}
      {update.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(update.error)}</p> : null}
    </section>
  )
}
