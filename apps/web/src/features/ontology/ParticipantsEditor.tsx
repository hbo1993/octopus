import { Pencil, Plus } from "lucide-react"
import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { isApiError } from "@/api/problem"
import type { NodeType, ParticipantDef, ParticipantDefUpdate } from "@/api/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useWorkspace } from "@/features/workspaces/api"

import { useAddParticipantDef, useRelationshipTypes, useUpdateParticipantDef } from "./api"
import { KEY_PATTERN, deriveKey } from "./datatypes"
import { MutationAlert } from "./MutationAlert"
import { participantTypeChoices } from "./participants"

const LABEL_MAX = 120
const MAX_ROLES = 20
type Slot = 1 | 2 | null

const SLOT_LABEL: Record<1 | 2, string> = { 1: "End 1", 2: "End 2" }

/** Participant roles of an association type: a list for everyone, add and edit for administrators. */
export function ParticipantsEditor({ workspaceId, nodeType }: { workspaceId: string; nodeType: NodeType }) {
  const workspace = useWorkspace(workspaceId)
  const canEdit = workspace.data?.role === "admin" && nodeType.archived_at === null
  const [editing, setEditing] = useState<ParticipantDef | "new" | null>(null)
  const roles = nodeType.participants
  return (
    <section className="border-t" aria-labelledby={`roles-${nodeType.id}`}>
      <h3 id={`roles-${nodeType.id}`} className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-fg-faint">
        Participant roles
      </h3>
      {roles.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">No participant roles yet.</p>
      ) : (
        <ul className="divide-y" aria-label={`Participant roles of ${nodeType.label}`}>
          {roles.map((role) => (
            <li key={role.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <span className="font-medium">{role.label}</span>{" "}
                <span className="font-mono text-xs text-fg-faint">{role.role_key}</span>
              </div>
              <span className="text-muted-foreground">via {role.relationship_type.label}</span>
              {role.required ? <Badge variant="secondary">Required</Badge> : null}
              {role.display_slot === 1 || role.display_slot === 2 ? (
                <Badge variant="outline">{SLOT_LABEL[role.display_slot]}</Badge>
              ) : null}
              {canEdit ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Edit role ${role.label} of ${nodeType.label}`}
                  onClick={() => setEditing(role)}
                >
                  <Pencil aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit && roles.length < MAX_ROLES ? (
        <div className="px-3 py-2">
          <Button size="sm" variant="outline" aria-label={`Add participant role to ${nodeType.label}`} onClick={() => setEditing("new")}>
            <Plus aria-hidden /> Add participant role
          </Button>
        </div>
      ) : null}
      {editing !== null ? (
        <Dialog open onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
            <ParticipantForm
              workspaceId={workspaceId}
              nodeType={nodeType}
              role={editing === "new" ? undefined : editing}
              close={() => setEditing(null)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  )
}

type FieldErrors = Partial<Record<"label" | "role_key" | "relationship_type_id" | "display_slot", string>>

/** Located server messages (loc ["body", field]) for the form's fields. */
function serverErrors(error: unknown): FieldErrors {
  const out: FieldErrors = {}
  if (!isApiError(error, "validation_failed")) return out
  for (const fe of error.fieldErrors) {
    const field = fe.loc[0] === "body" ? fe.loc[1] : fe.loc[0]
    if (field === "label" || field === "role_key" || field === "relationship_type_id" || field === "display_slot")
      out[field] ??= fe.msg || error.detail || "This value isn't valid."
  }
  return out
}

function ParticipantForm({
  workspaceId,
  nodeType,
  role,
  close,
}: {
  workspaceId: string
  nodeType: NodeType
  role?: ParticipantDef
  close: () => void
}) {
  const editing = role !== undefined
  const add = useAddParticipantDef(workspaceId)
  const update = useUpdateParticipantDef(workspaceId)
  const mutation = editing ? update : add
  const relationshipTypes = useRelationshipTypes(workspaceId, { enabled: !editing })
  const [label, setLabel] = useState(role?.label ?? "")
  const [customKey, setCustomKey] = useState<string | null>(null)
  const [typeId, setTypeId] = useState("")
  const [required, setRequired] = useState(role?.required ?? true)
  const [slot, setSlot] = useState<Slot>(role?.display_slot === 1 || role?.display_slot === 2 ? role.display_slot : null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const ids = {
    label: useId(),
    labelError: useId(),
    key: useId(),
    keyHint: useId(),
    keyError: useId(),
    type: useId(),
    typeHint: useId(),
    typeError: useId(),
    required: useId(),
    slotHint: useId(),
    slotError: useId(),
  }
  const server = serverErrors(mutation.error)
  const shown: FieldErrors = { ...server, ...errors }
  const key = customKey ?? deriveKey(label)
  const choices = participantTypeChoices(relationshipTypes.data ?? [], nodeType)
  const takenSlots = new Set(nodeType.participants.filter((p) => p.id !== role?.id).map((p) => p.display_slot))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = label.trim()
    const next: FieldErrors = {}
    if (!trimmed) next.label = "A label is required."
    else if (trimmed.length > LABEL_MAX) next.label = `Use at most ${LABEL_MAX} characters.`
    if (!editing && !KEY_PATTERN.test(key)) next.role_key = "Start with a lowercase letter; use only a-z, 0-9 and _ (max 63)."
    if (!editing && !typeId) next.relationship_type_id = "Choose a relationship type."
    setErrors(next)
    const first = next.label ? ids.label : next.role_key ? ids.key : next.relationship_type_id ? ids.type : null
    if (first) {
      document.getElementById(first)?.focus()
      return
    }
    const done = (saved: ParticipantDef) => {
      toast.success(editing ? `Saved ${saved.label}` : `Added ${saved.label}`)
      close()
    }
    if (role) {
      const body: ParticipantDefUpdate = {}
      if (trimmed !== role.label) body.label = trimmed
      if (required !== role.required) body.required = required
      if (slot !== role.display_slot) body.display_slot = slot
      if (Object.keys(body).length === 0) {
        close()
        return
      }
      update.mutate({ nodeTypeId: nodeType.id, participant: role, body }, { onSuccess: done })
    } else {
      add.mutate(
        {
          nodeTypeId: nodeType.id,
          body: { role_key: key, label: trimmed, relationship_type_id: typeId, required, display_slot: slot },
        },
        { onSuccess: done },
      )
    }
  }

  const describe = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" ") || undefined

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${role.label}` : `New participant role for ${nodeType.label}`}</DialogTitle>
        <DialogDescription>
          Each {nodeType.label} links one participant per role through a relationship from the {nodeType.label}.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.label}>Label</Label>
        <Input
          id={ids.label}
          value={label}
          maxLength={LABEL_MAX + 20}
          onChange={(e) => setLabel(e.target.value)}
          aria-required
          aria-invalid={shown.label ? true : undefined}
          aria-describedby={describe(shown.label && ids.labelError)}
        />
        {shown.label ? (
          <p id={ids.labelError} className="text-xs text-destructive">
            {shown.label}
          </p>
        ) : null}
      </div>

      {editing ? (
        <p className="text-sm">
          <span className="font-medium">Role key</span> <span className="font-mono">{role.role_key}</span>
          <span className="text-muted-foreground"> · via {role.relationship_type.label} (permanent)</span>
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.key}>Role key</Label>
            <Input
              id={ids.key}
              value={key}
              className="font-mono"
              onChange={(e) => setCustomKey(e.target.value)}
              aria-invalid={shown.role_key ? true : undefined}
              aria-describedby={describe(ids.keyHint, shown.role_key && ids.keyError)}
            />
            <p id={ids.keyHint} className="text-xs text-muted-foreground">
              Derived from the label. It can't be changed later.
            </p>
            {shown.role_key ? (
              <p id={ids.keyError} className="text-xs text-destructive">
                {shown.role_key}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.type}>Relationship type</Label>
            <select
              id={ids.type}
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
              aria-invalid={shown.relationship_type_id ? true : undefined}
              aria-describedby={describe(ids.typeHint, shown.relationship_type_id && ids.typeError)}
            >
              <option value="">Choose…</option>
              {choices.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <p id={ids.typeHint} className="text-xs text-muted-foreground">
              {relationshipTypes.isPending
                ? "Loading relationship types…"
                : choices.length === 0
                  ? `No directed relationship type starts from ${nodeType.label} yet. Create one first.`
                  : `Directed types whose source allows ${nodeType.label}. It can't be changed later.`}
            </p>
            {shown.relationship_type_id ? (
              <p id={ids.typeError} className="text-xs text-destructive">
                {shown.relationship_type_id}
              </p>
            ) : null}
          </div>
        </>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input
          id={ids.required}
          type="checkbox"
          className="size-4 accent-primary"
          checked={required}
          onChange={(e) => setRequired(e.target.checked)}
        />
        Required
      </label>

      <fieldset className="flex flex-col gap-1.5">
        <legend id={`${ids.slotHint}-legend`} className="mb-1 text-sm font-medium">
          Display as edge
        </legend>
        <div
          role="radiogroup"
          aria-labelledby={`${ids.slotHint}-legend`}
          aria-describedby={describe(ids.slotHint, shown.display_slot && ids.slotError)}
          className="flex flex-wrap gap-4"
        >
          {([null, 1, 2] as const).map((value) => {
            const taken = value !== null && takenSlots.has(value)
            return (
              <label key={String(value)} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={ids.slotHint}
                  className="size-4 accent-primary"
                  checked={slot === value}
                  disabled={taken}
                  onChange={() => setSlot(value)}
                />
                {value === null ? "Not shown" : SLOT_LABEL[value]}
                {taken ? <span className="text-xs text-muted-foreground">(used)</span> : null}
              </label>
            )
          })}
        </div>
        <p id={ids.slotHint} className="text-xs text-muted-foreground">
          On the graph a {nodeType.label} with one participant at each end can be drawn as a single edge from end 1 to end
          2, and its name can be derived as “end 1 – end 2”.
        </p>
        {shown.display_slot ? (
          <p id={ids.slotError} className="text-xs text-destructive">
            {shown.display_slot}
          </p>
        ) : null}
      </fieldset>

      <MutationAlert error={mutation.error} onReload={close} onFields={Object.keys(server).length > 0} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Saving…" : editing ? "Save changes" : "Add role"}
        </Button>
      </DialogFooter>
    </form>
  )
}
