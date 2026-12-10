import { toast } from "sonner"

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
import { MutationAlert } from "@/features/ontology/MutationAlert"

import { useDeleteRelationship, type NodeRelationship } from "./api"

/**
 * Delete relationship (G02 error correction): it was never true. Permanent, so it is a separate, confirmed action
 * (Cancel has the initial focus), distinct from End (it stopped being true) and Archive (hide, restorable). The
 * relationship as shown, at its version (If-Match), is the preview the user confirms.
 */
export function DeleteRelationshipDialog({
  workspaceId,
  relationship,
  subject,
  onClose,
  onReload,
  onDeleted,
}: {
  workspaceId: string
  relationship: NodeRelationship
  subject: { id: string; display_name: string }
  onClose: () => void
  /** Called once the server has deleted it (before onClose). The caller announces it, so no toast is raised. */
  onDeleted?: () => void
  onReload?: () => void
}) {
  const remove = useDeleteRelationship(workspaceId)
  const evidence = relationship.claim.evidence_count
  const confirm = () =>
    remove.mutate(
      { relationship, nodeIds: [subject.id, relationship.other.id] },
      {
        onSuccess: () => {
          if (onDeleted) onDeleted()
          else toast.success("Relationship deleted")
          onClose()
        },
      },
    )
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete relationship (entered in error)</AlertDialogTitle>
          <AlertDialogDescription>Use this only if it was never true. It is removed permanently.</AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-sm">
          {subject.display_name} {relationship.label} <strong className="font-semibold">{relationship.other.display_name}</strong>
          {relationship.context ? ` in ${relationship.context.display_name}` : ""}
        </p>
        {evidence > 0 ? (
          <p className="text-sm">{evidence === 1 ? "Its 1 evidence item is deleted too." : `Its ${evidence} evidence items are deleted too.`}</p>
        ) : null}
        <p className="text-sm text-muted-foreground">If it was true but has stopped, end it instead so it stays in history.</p>
        <MutationAlert
          error={remove.error}
          onReload={() => {
            remove.reset()
            onReload?.()
            onClose()
          }}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={(event) => {
              event.preventDefault()
              confirm()
            }}
          >
            {remove.isPending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
