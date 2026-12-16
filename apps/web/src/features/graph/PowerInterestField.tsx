import { useId } from "react"

import type { Node } from "@/api/types"
import { errorMessage } from "@/api/problem"
import { useUpdateNode } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"

import { POWER_INTEREST, type PowerInterest } from "./powerInterest"
import { PowerInterestBadge } from "./PowerInterestBadge"

/**
 * Power / interest of one node, for node types that enable it. Editors and administrators choose a value or
 * "Not set" through the same node update as every other edit (validated, audited); viewers read it.
 */
export function PowerInterestField({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const id = useId()
  const workspace = useWorkspace(workspaceId)
  const update = useUpdateNode(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const value = node.power_interest ?? null

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-1.5">
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        Power / interest
      </h3>
      {canEdit ? (
        <select
          aria-labelledby={`${id}-title`}
          aria-describedby={update.isError ? `${id}-error` : undefined}
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={value ?? ""}
          disabled={update.isPending}
          onChange={(e) => {
            const next = e.target.value as PowerInterest | ""
            // Keep the record's own save choice, as other single-field edits do.
            const mode = node.saved_as_draft ? "draft" : "active"
            update.mutate({ node, body: { power_interest: next || "clear", mode } })
          }}
        >
          <option value="">Not set</option>
          {POWER_INTEREST.map((entry) => (
            <option key={entry.key} value={entry.key}>
              {entry.label} ({entry.meaning.toLowerCase()})
            </option>
          ))}
        </select>
      ) : null}
      {value ? (
        <PowerInterestBadge value={value} />
      ) : !canEdit ? (
        <p className="text-sm text-muted-foreground">Not set</p>
      ) : null}
      {update.isError ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {errorMessage(update.error)}
        </p>
      ) : null}
    </section>
  )
}
