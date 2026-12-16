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
import { Badge } from "@/components/ui/badge"
import { type ClientEntryIn, clientClaimLabel } from "@/features/client/api"
import { ClientEntryForm } from "@/features/client/ClientEntryForm"

import { useCreateWorkspace } from "./api"

const NAME_MAX = 120

export function CreateWorkspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const create = useCreateWorkspace()
  const [name, setName] = useState("")
  const [nameError, setNameError] = useState<string | null>(null)
  // Step 2 (optional): client entries created with the workspace (ADR-0022).
  const [step, setStep] = useState<"name" | "client">("name")
  const [entries, setEntries] = useState<ClientEntryIn[]>([])
  const [entryFormKey, setEntryFormKey] = useState(0)
  const nameId = useId()
  const errorId = useId()

  const reset = () => {
    setName("")
    setNameError(null)
    setStep("name")
    setEntries([])
    create.reset()
  }

  const next = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return setNameError("A name is required.")
    if (trimmed.length > NAME_MAX) return setNameError(`Use at most ${NAME_MAX} characters.`)
    setNameError(null)
    setStep("client")
  }

  const submit = (clientEntries: ClientEntryIn[]) => {
    create.mutate(
      { name: name.trim(), data_flag: "synthetic", client_entries: clientEntries },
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
        {step === "client" ? (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Client information</DialogTitle>
              <DialogDescription>
                Optional. Add what applies to the whole engagement, such as the overview or the rules of engagement.
                You can add more later on the Client page.
              </DialogDescription>
            </DialogHeader>
            {entries.length ? (
              <ul aria-label="Client entries to add" className="flex flex-col gap-1.5">
                {entries.map((entry, index) => (
                  <li key={`${index}:${entry.title}`} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate font-medium">{entry.title}</span>
                    <Badge variant="outline">{clientClaimLabel(entry.claim_type ?? "observation")}</Badge>
                    <Button type="button" size="sm" variant="ghost" className="h-6 px-2"
                      aria-label={`Remove ${entry.title}`}
                      onClick={() => setEntries(entries.filter((_, i) => i !== index))}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <ClientEntryForm key={entryFormKey} submitLabel="Add entry"
              onSubmit={(entry) => { setEntries([...entries, entry]); setEntryFormKey((k) => k + 1) }} />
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
              <Button type="button" variant="outline" onClick={() => setStep("name")}>Back</Button>
              <Button type="button" variant="ghost" disabled={create.isPending} onClick={() => submit([])}>Skip</Button>
              <Button type="button" disabled={create.isPending || entries.length === 0} onClick={() => submit(entries)}>
                {create.isPending ? "Creating…" : "Create workspace"}
              </Button>
            </DialogFooter>
          </div>
        ) : (
        <form onSubmit={next} noValidate className="flex flex-col gap-4">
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
            <Button type="submit">Next</Button>
          </DialogFooter>
        </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
