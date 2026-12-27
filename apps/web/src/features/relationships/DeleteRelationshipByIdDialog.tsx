import { toast } from "sonner"

import { errorMessage } from "@/api/problem"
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

import { useDeleteRelationship, useRelationship } from "./api"

/**
 * Permanently delete one relationship, known only by its id (a graph edge or a Connected-to row): loads it
 * for its version and wording, asks for confirmation, then deletes it through the usual command (editors;
 * audited). Its notes go with it.
 */
export function DeleteRelationshipByIdDialog({ workspaceId, relationshipId, onClose, onDeleted }: {
  workspaceId: string
  relationshipId: string
  onClose: () => void
  onDeleted?: () => void
}) {
  const query = useRelationship(workspaceId, relationshipId)
  const remove = useDeleteRelationship(workspaceId)
  const rel = query.data
  const sentence = rel ? `${rel.source.display_name} ${rel.label_from_source} ${rel.target.display_name}` : "this relationship"
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !remove.isPending) onClose() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this relationship?</AlertDialogTitle>
          <AlertDialogDescription>
            “{sentence}” will be removed permanently, with its notes. Both records stay. To keep its history, end it instead
            from the record’s page.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {query.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(query.error)}</p> : null}
        {remove.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(remove.error)}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-white hover:bg-destructive/90"
            disabled={!rel || remove.isPending}
            onClick={(event) => {
              event.preventDefault()
              if (!rel) return
              remove.mutate(
                { relationship: { id: rel.id, version: rel.version }, nodeIds: [rel.source.id, rel.target.id] },
                {
                  onSuccess: () => {
                    toast.success("Relationship deleted")
                    onDeleted?.()
                    onClose()
                  },
                },
              )
            }}>
            {remove.isPending ? "Deleting…" : "Delete"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
