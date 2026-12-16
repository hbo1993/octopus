import { Pencil, TriangleAlert } from "lucide-react"
import { useId, useState } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { InlineChoice } from "@/components/layout/InlineChoice"
import { Button } from "@/components/ui/button"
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
  const [editingDate, setEditingDate] = useState(false)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const status = node.milestone_status ?? "not_started"
  const mode = node.saved_as_draft ? "draft" : "active"
  const open = status === "achieved" ? (node.open_dependencies ?? []) : []

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3 id={`${id}-title`} className="text-sm font-semibold">Milestone</h3>
      <InlineChoice<MilestoneStatus>
        label="Status"
        value={status}
        display={<StatusBadge status={status} />}
        choices={MILESTONE_STATUSES.map((s) => ({ value: s.key, label: s.label }))}
        canEdit={canEdit}
        pending={update.isPending}
        onSelect={(next) => update.mutate({ node, body: { milestone_status: next, mode } })}
      />
      <div role="group" aria-label="Target date" className="flex flex-col gap-0.5 text-sm">
        <span className="text-xs font-medium text-muted-foreground">Target date</span>
        <div className="-my-0.5 flex min-h-7 items-center gap-1">
        {editingDate ? (
          <Input id={`${id}-target`} aria-label="Target date" type="date" className="h-7 w-40" value={target} autoFocus
            disabled={update.isPending}
            onChange={(e) => setTarget(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { setTarget(node.starts_on ?? ""); setEditingDate(false) } }}
            onBlur={() => {
              setEditingDate(false)
              if (target && target !== node.starts_on) update.mutate({ node, body: { starts_on: target, mode } })
            }} />
        ) : (
          <>
            <span className="text-sm tabular-nums">{node.starts_on ? formatDateValue(node.starts_on, "day") : <span className="text-muted-foreground">Not set</span>}</span>
            {canEdit ? (
              <Button type="button" size="icon" variant="ghost" className="size-7 text-muted-foreground hover:text-foreground"
                aria-label="Change target date" onClick={() => setEditingDate(true)}>
                <Pencil aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </>
        )}
        </div>
      </div>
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
