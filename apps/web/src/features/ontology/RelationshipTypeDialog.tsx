import { useQueryClient } from "@tanstack/react-query"
import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import type { RelationshipType } from "@/api/types"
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
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import {
  CONFIRM_DOWNGRADE_MESSAGE,
  hasFieldErrors,
  ontologyFieldErrors,
  ontologyKeys,
  useCreateRelationshipType,
  useNodeTypes,
  useUpdateRelationshipType,
} from "./api"
import { KEY_PATTERN, COLOR_PRESETS, deriveKey } from "./datatypes"
import { DOWNGRADE_REASON_MESSAGE, isDowngrade, type Distribution } from "./distribution"
import { DistributionDefaultField } from "./DistributionDefaultField"
import { EndpointPicker, RelationshipSentence, type EndpointOption, type EndpointSelection } from "./EndpointPicker"
import { MutationAlert } from "./MutationAlert"

const LABEL_MAX = 120
const DESCRIPTION_MAX = 2000
const MAX_ENDPOINTS = 100

export function RelationshipTypeDialog({
  workspaceId,
  relationshipType,
  open,
  onOpenChange,
}: {
  workspaceId: string
  /** Present = edit mode (loosening only). */
  relationshipType?: RelationshipType
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {/* Form state lives inside the content so it resets whenever the dialog closes. */}
        <RelationshipTypeForm
          workspaceId={workspaceId}
          relationshipType={relationshipType}
          close={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function initialSelection(types: RelationshipType["source_types"] | undefined): EndpointSelection {
  if (types === undefined) return { any: true, ids: [] }
  return types === null ? { any: true, ids: [] } : { any: false, ids: types.map((t) => t.id) }
}

function RelationshipTypeForm({
  workspaceId,
  relationshipType,
  close,
}: {
  workspaceId: string
  relationshipType?: RelationshipType
  close: () => void
}) {
  const editing = relationshipType !== undefined
  const queryClient = useQueryClient()
  const nodeTypes = useNodeTypes(workspaceId)
  const create = useCreateRelationshipType(workspaceId)
  const update = useUpdateRelationshipType(workspaceId)
  const mutation = editing ? update : create

  const [label, setLabel] = useState(relationshipType?.label ?? "")
  const [description, setDescription] = useState(relationshipType?.description ?? "")
  const [color, setColor] = useState<string | null>(relationshipType?.color ?? null)
  const [customKey, setCustomKey] = useState<string | null>(null)
  const [forward, setForward] = useState(relationshipType?.forward_label ?? "")
  const [inverse, setInverse] = useState(relationshipType?.inverse_label ?? "")
  const [symmetric, setSymmetric] = useState(relationshipType?.is_symmetric ?? false)
  const [selfLoop, setSelfLoop] = useState(relationshipType?.allow_self_loop ?? false)
  const [source, setSource] = useState<EndpointSelection>(initialSelection(relationshipType?.source_types))
  const [target, setTarget] = useState<EndpointSelection>(initialSelection(relationshipType?.target_types))
  const [distribution, setDistribution] = useState<Distribution>(relationshipType?.distribution_default ?? "standard")
  const [confirmed, setConfirmed] = useState(false)
  const [reason, setReason] = useState("")
  const [errors, setErrors] = useState<{
    distribution?: string
    reason?: string
    label?: string
    key?: string
    forward?: string
    inverse?: string
    source?: string
    target?: string
  }>({})
  const ids = {
    label: useId(),
    labelError: useId(),
    key: useId(),
    keyHint: useId(),
    keyError: useId(),
    confirm: useId(),
    reason: useId(),
    forward: useId(),
    forwardError: useId(),
    inverse: useId(),
    inverseError: useId(),
    description: useId(),
    source: useId(),
    target: useId(),
  }

  const key = customKey ?? deriveKey(label)
  const downgrade = isDowngrade(relationshipType?.distribution_default, distribution)
  const server = ontologyFieldErrors(mutation.error, downgrade)
  // Symmetric: the inverse is the forward label and the target mirrors the source.
  const effectiveInverse = symmetric ? forward : inverse
  const effectiveTarget = symmetric ? source : target

  // Existing endpoints (even archived ones) stay visible and locked in edit mode.
  const lockedSource = relationshipType?.source_types?.map((t) => t.id) ?? []
  const lockedTarget = relationshipType?.target_types?.map((t) => t.id) ?? []
  const options: EndpointOption[] = (() => {
    const active: EndpointOption[] = (nodeTypes.data ?? []).map((t) => ({ id: t.id, key: t.key, label: t.label }))
    const known = new Set(active.map((o) => o.id))
    const extra: EndpointOption[] = []
    for (const t of [...(relationshipType?.source_types ?? []), ...(relationshipType?.target_types ?? [])]) {
      if (known.has(t.id)) continue
      known.add(t.id)
      extra.push({ ...t, archived: true })
    }
    return [...active, ...extra]
  })()
  const pickerStatus = nodeTypes.isError ? "error" : nodeTypes.isPending ? "loading" : "ready"
  const retryNodeTypes = () => void nodeTypes.refetch()
  const names = (sel: EndpointSelection) =>
    sel.any
      ? null
      : sel.ids.map((id) => options.find((o) => o.id === id)?.label).filter((n): n is string => n !== undefined)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = label.trim()
    const next: typeof errors = {}
    if (!trimmed) next.label = "A label is required."
    else if (trimmed.length > LABEL_MAX) next.label = `Use at most ${LABEL_MAX} characters.`
    if (!editing && customKey !== null && !KEY_PATTERN.test(customKey))
      next.key = "Start with a lowercase letter; use only a-z, 0-9 and _ (max 63)."
    if (!forward.trim()) next.forward = "A forward label is required, for example “leads”."
    if (!symmetric && !inverse.trim()) next.inverse = "An inverse label is required, for example “led by”."
    if (!source.any && source.ids.length === 0) next.source = "Choose at least one type, or Any type."
    if (!source.any && source.ids.length > MAX_ENDPOINTS) next.source = `Choose at most ${MAX_ENDPOINTS} types.`
    if (!symmetric && !target.any && target.ids.length === 0) next.target = "Choose at least one type, or Any type."
    if (!symmetric && !target.any && target.ids.length > MAX_ENDPOINTS) next.target = `Choose at most ${MAX_ENDPOINTS} types.`
    if (downgrade && !confirmed) next.distribution = CONFIRM_DOWNGRADE_MESSAGE
    if (downgrade && !reason.trim()) next.reason = DOWNGRADE_REASON_MESSAGE
    setErrors(next)
    const order: (keyof typeof next)[] = ["label", "key", "forward", "inverse", "source", "target", "distribution", "reason"]
    const first = order.find((k) => next[k])
    if (first) {
      const fieldIds = { label: ids.label, key: ids.key, forward: ids.forward, inverse: ids.inverse, source: ids.source, target: ids.target, distribution: ids.confirm, reason: ids.reason } as Record<string, string>
      if (fieldIds[first]) document.getElementById(fieldIds[first])?.focus()
      return
    }

    const done = (saved: RelationshipType) => {
      toast.success(editing ? `Saved ${saved.label}` : `Created ${saved.label}`)
      close()
    }
    if (relationshipType) {
      const addSource = source.any ? [] : source.ids.filter((id) => !lockedSource.includes(id))
      const addTarget = effectiveTarget.any ? [] : effectiveTarget.ids.filter((id) => !lockedTarget.includes(id))
      update.mutate(
        {
          relationshipType,
          body: {
            label: trimmed,
            description: description.trim() || null,
            color,
            forward_label: forward.trim(),
            inverse_label: effectiveInverse.trim(),
            add_source_type_ids: addSource,
            add_target_type_ids: addTarget,
            source_any: source.any && relationshipType.source_types !== null,
            target_any: effectiveTarget.any && relationshipType.target_types !== null,
            ...(distribution !== relationshipType.distribution_default ? { distribution_default: distribution } : {}),
            confirm: downgrade,
            ...(downgrade ? { reason: reason.trim() } : {}),
          },
        },
        { onSuccess: done },
      )
    } else {
      create.mutate(
        {
          label: trimmed,
          ...(customKey !== null ? { key: customKey } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(color ? { color } : {}),
          forward_label: forward.trim(),
          ...(symmetric ? {} : { inverse_label: inverse.trim() }),
          is_symmetric: symmetric,
          source_type_ids: source.any ? null : source.ids,
          target_type_ids: effectiveTarget.any ? null : effectiveTarget.ids,
          allow_self_loop: selfLoop,
          distribution_default: distribution,
        },
        { onSuccess: done },
      )
    }
  }

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.relationshipTypes(workspaceId) })
    close()
  }

  const fieldError = (id: string, message?: string) =>
    message ? (
      <p id={id} className="text-xs text-destructive">
        {message}
      </p>
    ) : null

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${relationshipType.label}` : "New relationship type"}</DialogTitle>
        <DialogDescription>
          {editing
            ? "Relationship types can only be loosened: add allowed types or open an end to any type. Existing endpoints stay."
            : "A relationship type defines how two kinds of things can be linked, and what each direction is called."}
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
          aria-invalid={errors.label ? true : undefined}
          aria-describedby={errors.label ? ids.labelError : undefined}
        />
        {fieldError(ids.labelError, errors.label)}
      </div>

      <div className="flex flex-col gap-1.5">
        {editing ? <span className="text-sm font-medium leading-none">Key</span> : <Label htmlFor={ids.key}>Key</Label>}
        {editing ? (
          <p id={ids.key} className="font-mono text-sm">
            {relationshipType.key}
          </p>
        ) : (
          <Input
            id={ids.key}
            value={key}
            className="font-mono"
            onChange={(e) => setCustomKey(e.target.value)}
            aria-invalid={errors.key ? true : undefined}
            aria-describedby={[ids.keyHint, errors.key ? ids.keyError : null].filter(Boolean).join(" ")}
          />
        )}
        <p id={ids.keyHint} className="text-xs text-muted-foreground">
          {editing ? "The key is permanent." : "Derived from the label. It can't be changed later."}
        </p>
        {fieldError(ids.keyError, errors.key)}
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={symmetric}
          disabled={editing}
          onChange={(e) => setSymmetric(e.target.checked)}
        />
        Symmetric (the same in both directions, such as “works with”)
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.forward}>Forward label</Label>
          <Input
            id={ids.forward}
            value={forward}
            placeholder="leads"
            onChange={(e) => setForward(e.target.value)}
            aria-required
            aria-invalid={errors.forward ? true : undefined}
            aria-describedby={errors.forward ? ids.forwardError : undefined}
          />
          {fieldError(ids.forwardError, errors.forward)}
        </div>
        {symmetric ? null : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.inverse}>Inverse label</Label>
            <Input
              id={ids.inverse}
              value={inverse}
              placeholder="led by"
              onChange={(e) => setInverse(e.target.value)}
              aria-required
              aria-invalid={errors.inverse ? true : undefined}
              aria-describedby={errors.inverse ? ids.inverseError : undefined}
            />
            {fieldError(ids.inverseError, errors.inverse)}
          </div>
        )}
      </div>

      <EndpointPicker
        legend={symmetric ? "Allowed types" : "Source types"}
        options={options}
        value={source}
        onChange={(next) => setSource(next)}
        lockedIds={lockedSource}
        anyLocked={editing && relationshipType.source_types === null}
        error={errors.source}
        id={ids.source}
        status={pickerStatus}
        onRetry={retryNodeTypes}
      />
      {symmetric ? (
        <p className="text-xs text-muted-foreground">Symmetric types use the same allowed types on both ends.</p>
      ) : (
        <EndpointPicker
          legend="Target types"
          options={options}
          value={target}
          onChange={(next) => setTarget(next)}
          lockedIds={lockedTarget}
          anyLocked={editing && relationshipType.target_types === null}
          error={errors.target}
          id={ids.target}
          status={pickerStatus}
          onRetry={retryNodeTypes}
        />
      )}

      <div className="rounded-md border bg-surface-1 p-3">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-fg-faint">Preview</p>
        <RelationshipSentence
          sourceNames={names(source)}
          targetNames={names(effectiveTarget)}
          forwardLabel={forward}
          inverseLabel={effectiveInverse}
          symmetric={symmetric}
        />
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={selfLoop}
          disabled={editing}
          onChange={(e) => setSelfLoop(e.target.checked)}
        />
        Allow an item to link to itself
        {editing ? <span className="text-xs text-fg-faint">(fixed after creation)</span> : null}
      </label>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.description}>Description (optional)</Label>
        <Textarea
          id={ids.description}
          rows={2}
          maxLength={DESCRIPTION_MAX}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Color</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Color">
          {COLOR_PRESETS.map((c, i) => {
            const checked = color === c.value
            const tabStop = color === null ? i === 0 : checked
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={c.name}
                tabIndex={tabStop ? 0 : -1}
                onClick={() => setColor(checked ? null : c.value)}
                onKeyDown={(e) => {
                  const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0
                  if (!delta) return
                  e.preventDefault()
                  const n = (i + delta + COLOR_PRESETS.length) % COLOR_PRESETS.length
                  setColor(COLOR_PRESETS[n].value)
                  ;(e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus()
                }}
                className={cn(
                  "size-6 rounded-full border border-black/10 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
                  checked && "ring-2 ring-ring ring-offset-2 ring-offset-background",
                )}
                style={{ backgroundColor: c.value }}
              />
            )
          })}
        </div>
      </fieldset>

      <DistributionDefaultField
        value={distribution}
        initial={relationshipType?.distribution_default}
        onChange={(next) => {
          setDistribution(next)
          setErrors((prev) => ({ ...prev, distribution: undefined }))
          if (server.distribution_default) mutation.reset()
        }}
        confirmed={confirmed}
        onConfirmedChange={(next) => {
          setConfirmed(next)
          if (next) setErrors((prev) => ({ ...prev, distribution: undefined }))
        }}
        error={errors.distribution ?? server.distribution_default}
        confirmInputId={ids.confirm}
        reason={reason}
        onReasonChange={(next) => {
          setReason(next)
          if (next.trim()) setErrors((prev) => ({ ...prev, reason: undefined }))
          if (server.reason) mutation.reset()
        }}
        reasonError={errors.reason ?? server.reason}
        reasonInputId={ids.reason}
      />

      <MutationAlert error={mutation.error} onReload={reload} staleConfirmation={!downgrade} onFields={hasFieldErrors(server)} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Saving…" : editing ? "Save changes" : "Create relationship type"}
        </Button>
      </DialogFooter>
    </form>
  )
}
