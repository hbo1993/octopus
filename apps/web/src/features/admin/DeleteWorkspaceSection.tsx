import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Trash2 } from "lucide-react"
import { useId, useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { Workspace } from "@/api/types"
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
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { forgetWorkspace, useDeleteWorkspace } from "@/features/workspaces/api"

/**
 * Danger zone: permanently delete the whole workspace. Rendered only for the administrator who
 * created it (`can_delete`); the API and the database enforce the same rule.
 */
export function DeleteWorkspaceSection({ workspace }: { workspace: Workspace }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState("")
  const inputId = useId()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const deleteWorkspace = useDeleteWorkspace(workspace.id)

  if (!workspace.can_delete) return null

  const matches = typed.trim() === workspace.name

  const onOpenChange = (next: boolean) => {
    if (deleteWorkspace.isPending) return
    setOpen(next)
    if (!next) setTyped("")
  }

  const confirm = () => {
    if (!matches) return
    deleteWorkspace.mutate(
      { version: workspace.version, confirmName: typed.trim() },
      {
        onSuccess: async () => {
          setOpen(false)
          await navigate({ to: "/workspaces", replace: true })
          forgetWorkspace(queryClient, workspace.id)
          toast.success(`${workspace.name} was deleted`)
        },
        onError: (error) => {
          if (isApiError(error, "version_conflict")) {
            void queryClient.invalidateQueries({ queryKey: ["w", workspace.id, "detail"] })
          }
          toast.error(errorMessage(error))
        },
      },
    )
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className="mt-10 rounded-xl border border-destructive/40 p-4">
      <h2 id={`${inputId}-title`} className="text-sm font-semibold text-destructive">
        Delete workspace
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Permanently delete this workspace and everything in it, for every member. This cannot be undone. Only you can
        do this, because you created it.
      </p>
      <Button variant="destructive" size="sm" className="mt-3" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden /> Delete workspace
      </Button>

      <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {workspace.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Everything in this workspace is permanently deleted for all members: records, links, tasks, imports,
              Octopilot chats and client entries. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              confirm()
            }}
          >
            <Label htmlFor={inputId}>
              Type <span className="font-semibold">{workspace.name}</span> to confirm
            </Label>
            <Input
              id={inputId}
              value={typed}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
            />
          </form>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteWorkspace.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!matches || deleteWorkspace.isPending}
              onClick={(event) => {
                event.preventDefault()
                confirm()
              }}
            >
              {deleteWorkspace.isPending ? "Deleting…" : "Delete workspace"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
