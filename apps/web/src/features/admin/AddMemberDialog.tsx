import { Info } from "lucide-react"
import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import { ROLE_LABEL, ROLES, type Role } from "@/api/types"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"

import { useAddMember } from "./api"

const REASON_MAX = 500
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/

interface Errors {
  email?: string
  reason?: string
}

export function AddMemberDialog({
  workspaceId,
  open,
  onOpenChange,
}: {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const add = useAddMember(workspaceId)
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<Role>("viewer")
  const [reason, setReason] = useState("")
  const [errors, setErrors] = useState<Errors>({})
  const ids = {
    email: useId(),
    emailError: useId(),
    role: useId(),
    reason: useId(),
    reasonHint: useId(),
    reasonError: useId(),
  }

  const reset = () => {
    setEmail("")
    setRole("viewer")
    setReason("")
    setErrors({})
    add.reset()
  }

  const close = (next: boolean) => {
    if (!next) reset()
    onOpenChange(next)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmedEmail = email.trim()
    const trimmedReason = reason.trim()
    const nextErrors: Errors = {}
    if (!EMAIL_RE.test(trimmedEmail)) nextErrors.email = "Enter the person's email address."
    if (!trimmedReason) nextErrors.reason = "A reason is required."
    else if (trimmedReason.length > REASON_MAX) nextErrors.reason = `Use at most ${REASON_MAX} characters.`
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      const first = nextErrors.email ? ids.email : ids.reason
      document.getElementById(first)?.focus()
      return
    }
    add.mutate(
      { email: trimmedEmail, role, reason: trimmedReason },
      {
        onSuccess: (member) => {
          toast.success(`${member.display_name || member.email} added as ${ROLE_LABEL[member.role]}`, {
            description: "All administrators have been notified.",
          })
          close(false)
        },
      },
    )
  }

  const serverError =
    add.error && !isApiError(add.error, "unauthenticated")
      ? isApiError(add.error, "validation_failed") && !add.error.detail
        ? "We couldn't add this person. They need to have signed in to Octopus at least once."
        : errorMessage(add.error)
      : null

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Add member</DialogTitle>
            <DialogDescription>This person will see everything in this workspace.</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.email}>Email</Label>
            <Input
              id={ids.email}
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={errors.email ? ids.emailError : undefined}
              placeholder="name@example.test"
            />
            {errors.email ? (
              <p id={ids.emailError} className="text-xs text-destructive">
                {errors.email}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.role}>Role</Label>
            <Select value={role} onValueChange={(value) => setRole(value as Role)}>
              <SelectTrigger id={ids.role} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.reason}>Reason</Label>
            <Textarea
              id={ids.reason}
              value={reason}
              rows={3}
              maxLength={REASON_MAX}
              onChange={(e) => setReason(e.target.value)}
              aria-required
              aria-invalid={errors.reason ? true : undefined}
              aria-describedby={[ids.reasonHint, errors.reason ? ids.reasonError : null].filter(Boolean).join(" ")}
            />
            <div className="flex justify-between gap-2 text-xs">
              <span id={ids.reasonHint} className="text-muted-foreground">
                Required. Why does this person need access? Kept in the membership record, not in the audit log.
              </span>
              <span className="tabular shrink-0 text-fg-faint" aria-hidden>
                {reason.length}/{REASON_MAX}
              </span>
            </div>
            {errors.reason ? (
              <p id={ids.reasonError} className="text-xs text-destructive">
                {errors.reason}
              </p>
            ) : null}
          </div>

          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Info aria-hidden className="size-3.5" /> All administrators will be notified.
          </p>

          {serverError ? (
            <Alert variant="destructive">
              <AlertDescription>{serverError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={add.isPending}>
              {add.isPending ? "Adding…" : "Add member"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
