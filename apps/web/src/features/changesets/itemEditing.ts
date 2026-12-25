import type { useNodeTypes } from "@/features/ontology/api"

import type { ChangeItem } from "./api"

export type NodeTypeList = ReturnType<typeof useNodeTypes>["data"]

/** Events and milestones can't be created without a date: the label of the date a new one needs. */
export function dateLabelFor(types: NodeTypeList, item: ChangeItem): string | undefined {
  if (item.action !== "create_node") return undefined
  const type = types?.find((t) => t.key === item.node.node_type_key)
  return type?.is_event ? "Date" : type?.is_milestone ? "Target date" : undefined
}

/** The items a reviewer can change before applying (in the change set page or in Octopilot's chat). */
export type EditableItem = Extract<ChangeItem, { action: "create_node" | "create_relationship" | "rename_node" | "set_node_role" | "set_relationship_validity" | "edit_node_fields" }>
export const isEditableItem = (item: ChangeItem): item is EditableItem =>
  item.action === "create_node" || item.action === "create_relationship" || item.action === "edit_node_fields" ||
  item.action === "rename_node" || item.action === "set_node_role" || item.action === "set_relationship_validity"
