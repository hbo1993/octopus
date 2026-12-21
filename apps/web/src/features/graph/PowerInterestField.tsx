import { Gauge } from "lucide-react"

import type { Node } from "@/api/types"
import { InlineChoice } from "@/components/layout/InlineChoice"
import { useUpdateNode } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"

import { POWER_INTEREST, type PowerInterest } from "./powerInterest"
import { PowerInterestBadge } from "./PowerInterestBadge"

/**
 * Power / interest of one node, for node types that enable it: the badge (or "Not set"), with a small
 * edit button for editors and administrators. Saving goes through the same node update as every other
 * edit (validated, audited); viewers read it.
 */
export function PowerInterestField({ workspaceId, node }: { workspaceId: string; node: Node }) {
  const workspace = useWorkspace(workspaceId)
  const update = useUpdateNode(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const value = node.power_interest ?? null

  return (
    <InlineChoice<PowerInterest | "">
      label="Power / interest"
      icon={Gauge}
      value={value ?? ""}
      display={value ? <PowerInterestBadge value={value} /> : <span className="text-sm text-muted-foreground">Not set</span>}
      choices={[
        ...POWER_INTEREST.map((entry) => ({ value: entry.key, label: <PowerInterestBadge value={entry.key} />, hint: entry.meaning })),
        { value: "" as const, label: "Not set" },
      ]}
      canEdit={canEdit}
      pending={update.isPending}
      error={update.isError ? update.error : undefined}
      onSelect={(next) => {
        // Keep the record's own save choice, as other single-field edits do.
        const mode = node.saved_as_draft ? "draft" : "active"
        update.mutate({ node, body: { power_interest: next || "clear", mode } })
      }}
    />
  )
}
