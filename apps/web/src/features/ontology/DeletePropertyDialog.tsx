import { toast } from "sonner"

import { errorMessage } from "@/api/problem"
import type { NodeType, PropertyDef } from "@/api/types"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

import { useDeletePropertyDef, usePropertyImpact } from "./api"

/** Permanent delete of a property: the warning names how many entities lose their value. */
export function DeletePropertyDialog({
  workspaceId,
  nodeType,
  property,
  onOpenChange,
}: {
  workspaceId: string
  nodeType: NodeType
  property: PropertyDef
  onOpenChange: (open: boolean) => void
}) {
  const impact = usePropertyImpact(workspaceId, nodeType.id, property.id)
  const remove = useDeletePropertyDef(workspaceId)
  const count = impact.data?.entity_count
  const entities = count === 1 ? "entity" : "entities"

  const confirm = () => {
    if (!impact.data) return
    remove.mutate(
      { nodeTypeId: nodeType.id, property, fingerprint: impact.data.fingerprint },
      {
        onSuccess: () => {
          toast.success(`${property.label} deleted`)
          onOpenChange(false)
        },
        onError: (error) => {
          toast.error(errorMessage(error))
          void impact.refetch()
        },
      },
    )
  }

  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete property {property.label}?</AlertDialogTitle>
          <AlertDialogDescription>
            {impact.isPending
              ? "Counting the entities that have a value…"
              : impact.error
                ? errorMessage(impact.error)
                : `This permanently deletes the ${property.label} value from all ${count} ${entities} of type ${nodeType.label}, including its history. This can't be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!impact.data || remove.isPending}
            onClick={(event) => {
              event.preventDefault()
              confirm()
            }}
          >
            {remove.isPending ? "Deleting…" : "Delete property"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
