import type { Node } from "@/api/types"
import { InlineChoice } from "@/components/layout/InlineChoice"
import { useUpdateNode } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"

import { valuesIn, withCategoryValue, type GroupCategory } from "./api"
import { PickOneWarning } from "./GroupPicker"

/**
 * One group category of a record in the inspector ("Company  DGE ✎"), like the Power / interest row.
 * Picking a value replaces the record's value in this category only, through the ordinary node update
 * (the full groups array is sent). A record still holding several values shows "Pick one <Category>".
 */
export function CategoryField({ workspaceId, node, category }: { workspaceId: string; node: Node; category: GroupCategory }) {
  const workspace = useWorkspace(workspaceId)
  const update = useUpdateNode(workspaceId)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const groups = node.groups ?? []
  const held = valuesIn(category, groups)
  const current = held.length === 1 ? held[0] : ""

  return (
    <InlineChoice<string>
      label={category.name}
      value={current}
      display={held.length ? (
        <span className="flex items-center gap-2">
          <span>{held.join(", ")}</span>
          {held.length > 1 ? <PickOneWarning category={category} /> : null}
        </span>
      ) : <span className="text-sm text-muted-foreground">Not set</span>}
      choices={[
        ...category.values.map((value) => ({ value: value.name, label: value.name })),
        { value: "", label: "Not set" },
      ]}
      canEdit={canEdit}
      pending={update.isPending}
      error={update.isError ? update.error : undefined}
      onSelect={(next) => {
        const mode = node.saved_as_draft ? "draft" : "active"
        update.mutate({ node, body: { groups: withCategoryValue(category, groups, next), mode } })
      }}
    />
  )
}
