import { useNavigate } from "@tanstack/react-router"
import { useId, useState, type FormEvent } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DataFlagChip } from "@/components/shell/DataFlagChip"

import { useCreateWorkspace } from "./api"

const NAME_MAX = 120

export function CreateWorkspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const create = useCreateWorkspace()
  const [name, setName] = useState("")
  const [nameError, setNameError] = useState<string | null>(null)
  const nameId = useId()
  const errorId = useId()

  const reset = () => {
    setName("")
    setNameError(null)
    create.reset()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return setNameError("A name is required.")
    if (trimmed.length > NAME_MAX) return setNameError(`Use at most ${NAME_MAX} characters.`)
    setNameError(null)
    create.mutate(
      { name: trimmed, data_flag: "synthetic" },
      {
        onSuccess: (workspace) => {
          onOpenChange(false)
          reset()
          void navigate({ to: "/w/$workspaceId/graph", params: { workspaceId: workspace.id } })
        },
      },
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Create workspace</DialogTitle>
            <DialogDescription>
              A workspace is a security boundary for one client or engagement. Nothing is shared between workspaces.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? errorId : undefined}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Demo engagement"
            />
            {nameError ? (
              <p id={errorId} className="text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Data</span>
            <div className="flex items-start gap-2 rounded-md border bg-surface-2 p-2.5 text-xs text-muted-foreground">
              <DataFlagChip flag="synthetic" className="mt-px" />
              <span>
                Synthetic data only. Real client data needs explicit client and Unit8 approval and is not available yet.
              </span>
            </div>
          </div>

          {create.error && !isApiError(create.error, "unauthenticated") ? (
            <Alert variant="destructive">
              <AlertDescription>
                {isApiError(create.error, "forbidden_action")
                  ? "You don't have permission to create workspaces."
                  : errorMessage(create.error)}
              </AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? "Creating…" : "Create workspace"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
