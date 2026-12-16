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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import {
  hasFieldErrors,
  ontologyFieldErrors,
  ontologyKeys,
  useCreateRelationshipType,
  useNodeTypes,
  useUpdateRelationshipType,
} from "./api"
import { COLOR_PRESETS } from "./datatypes"
import { EndpointPicker, RelationshipSentence, type EndpointOption, type EndpointSelection } from "./EndpointPicker"
import { MutationAlert } from "./MutationAlert"
import {
  DUPLICATE_OPTIONS,
  DUPLICATE_POLICY_LOOSENING_ORDER,
  LOOSEN_ONLY_HINT,
  MAX_PER_LIMIT,
  SCOPE_LOOSENING_ORDER,
  SCOPE_OPTIONS,
  tightens,
  type CardinalityScope,
  type DuplicatePolicy,
} from "./rules"

const LABEL_MAX = 120
const DESCRIPTION_MAX = 2000
const MAX_ENDPOINTS = 100

type RelationshipSuggestion = {
  label: string
  sourceIds: string[]
  targetIds: string[]
}

export function RelationshipTypeDialog({
  workspaceId,
  relationshipType,
  suggestion,
  open,
  onOpenChange,
}: {
  workspaceId: string
  /** Present = edit mode (loosening only). */
  relationshipType?: RelationshipType
  suggestion?: RelationshipSuggestion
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
          suggestion={suggestion}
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

/** "" = no limit (null); anything else is sent as a number and validated by the server. */
function parseMax(value: string): number | null {
  return value.trim() === "" ? null : Number(value)
}

function RelationshipTypeForm({
  workspaceId,
  relationshipType,
  suggestion,
  close,
}: {
  workspaceId: string
  relationshipType?: RelationshipType
  suggestion?: RelationshipSuggestion
  close: () => void
}) {
  const editing = relationshipType !== undefined
  const queryClient = useQueryClient()
  const nodeTypes = useNodeTypes(workspaceId)
  const create = useCreateRelationshipType(workspaceId)
  const update = useUpdateRelationshipType(workspaceId)
  const mutation = editing ? update : create

  const [label, setLabel] = useState(relationshipType?.label ?? suggestion?.label ?? "")
  const [description, setDescription] = useState(relationshipType?.description ?? "")
  const [color, setColor] = useState<string | null>(relationshipType?.color ?? null)
  const [forward, setForward] = useState(relationshipType?.forward_label ?? suggestion?.label ?? "")
  const [inverse, setInverse] = useState(relationshipType?.inverse_label ?? "")
  const [symmetric, setSymmetric] = useState(relationshipType?.is_symmetric ?? false)
  const [selfLoop, setSelfLoop] = useState(relationshipType?.allow_self_loop ?? false)
  const [acyclic, setAcyclic] = useState(relationshipType?.is_acyclic ?? false)
  const [ownership, setOwnership] = useState(relationshipType?.is_ownership ?? false)
  const [source, setSource] = useState<EndpointSelection>(
    suggestion ? { any: false, ids: suggestion.sourceIds } : initialSelection(relationshipType?.source_types),
  )
  const [target, setTarget] = useState<EndpointSelection>(
    suggestion ? { any: false, ids: suggestion.targetIds } : initialSelection(relationshipType?.target_types),
  )
  const [context, setContext] = useState<EndpointSelection>({
    any: false,
    ids: relationshipType?.context_types?.map((t) => t.id) ?? [],
  })
  const [maxSource, setMaxSource] = useState(relationshipType?.max_per_source?.toString() ?? "")
  const [maxTarget, setMaxTarget] = useState(relationshipType?.max_per_target?.toString() ?? "")
  const [scope, setScope] = useState<CardinalityScope>(relationshipType?.cardinality_scope ?? "global")
  const [duplicates, setDuplicates] = useState<DuplicatePolicy>(relationshipType?.duplicate_policy ?? "flag_overlapping")
  const [errors, setErrors] = useState<{
    label?: string
    forward?: string
    inverse?: string
    source?: string
    target?: string
  }>({})
  const ids = {
    label: useId(),
    labelError: useId(),
    forward: useId(),
    forwardError: useId(),
    inverse: useId(),
    inverseError: useId(),
    description: useId(),
    source: useId(),
    target: useId(),
    context: useId(),
    maxSource: useId(),
    maxTarget: useId(),
    maxHint: useId(),
    maxSourceError: useId(),
    maxTargetError: useId(),
    scope: useId(),
    scopeHint: useId(),
    scopeError: useId(),
    duplicates: useId(),
    duplicatesHint: useId(),
    duplicatesError: useId(),
  }

  const server = ontologyFieldErrors(mutation.error)
  // Symmetric: the inverse is the forward label and the target mirrors the source.
  const effectiveInverse = symmetric ? forward : inverse
  const effectiveTarget = symmetric ? source : target

  // Existing endpoints (even archived ones) stay visible and locked in edit mode.
  const lockedSource = relationshipType?.source_types?.map((t) => t.id) ?? []
  const lockedTarget = relationshipType?.target_types?.map((t) => t.id) ?? []
  const lockedContext = relationshipType?.context_types?.map((t) => t.id) ?? []
  const options: EndpointOption[] = (() => {
    const active: EndpointOption[] = (nodeTypes.data ?? []).map((t) => ({ id: t.id, key: t.key, label: t.label, nodeType: t }))
    const known = new Set(active.map((o) => o.id))
    const extra: EndpointOption[] = []
    for (const t of [
      ...(relationshipType?.source_types ?? []),
      ...(relationshipType?.target_types ?? []),
      ...(relationshipType?.context_types ?? []),
    ]) {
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
    if (!forward.trim()) next.forward = "A forward label is required, for example “leads”."
    if (!symmetric && !inverse.trim()) next.inverse = "An inverse label is required, for example “led by”."
    if (!source.any && source.ids.length === 0) next.source = "Choose at least one type, or Any type."
    if (!source.any && source.ids.length > MAX_ENDPOINTS) next.source = `Choose at most ${MAX_ENDPOINTS} types.`
    if (!symmetric && !target.any && target.ids.length === 0) next.target = "Choose at least one type, or Any type."
    if (!symmetric && !target.any && target.ids.length > MAX_ENDPOINTS) next.target = `Choose at most ${MAX_ENDPOINTS} types.`
    setErrors(next)
    const order: (keyof typeof next)[] = ["label", "forward", "inverse", "source", "target"]
    const first = order.find((k) => next[k])
    if (first) {
      const fieldIds = { label: ids.label, forward: ids.forward, inverse: ids.inverse, source: ids.source, target: ids.target } as Record<string, string>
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
            add_context_type_ids: context.ids.filter((id) => !lockedContext.includes(id)),
            ...(parseMax(maxSource) !== relationshipType.max_per_source ? { max_per_source: parseMax(maxSource) } : {}),
            ...(parseMax(maxTarget) !== relationshipType.max_per_target ? { max_per_target: parseMax(maxTarget) } : {}),
            ...(scope !== relationshipType.cardinality_scope ? { cardinality_scope: scope } : {}),
            ...(duplicates !== relationshipType.duplicate_policy ? { duplicate_policy: duplicates } : {}),
          },
        },
        { onSuccess: done },
      )
    } else {
      create.mutate(
        {
          label: trimmed,
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(color ? { color } : {}),
          forward_label: forward.trim(),
          ...(symmetric ? {} : { inverse_label: inverse.trim() }),
          is_symmetric: symmetric,
          source_type_ids: source.any ? null : source.ids,
          target_type_ids: effectiveTarget.any ? null : effectiveTarget.ids,
          allow_self_loop: selfLoop,
          is_acyclic: !symmetric && acyclic,
          is_ownership: ownership,
          context_type_ids: context.ids.length ? context.ids : null,
          max_per_source: symmetric ? null : parseMax(maxSource),
          max_per_target: symmetric ? null : parseMax(maxTarget),
          cardinality_scope: scope,
          duplicate_policy: duplicates,
        },
        { onSuccess: done },
      )
    }
  }

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.relationshipTypes(workspaceId) })
    close()
  }

  const clearRule = (field: keyof typeof server.rules) => {
    if (server.rules[field]) mutation.reset()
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
      {symmetric ? null : (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={acyclic}
            disabled={editing}
            onChange={(e) => setAcyclic(e.target.checked)}
          />
          No cycles (for example "depends on": a link that would loop back is refused)
          {editing ? <span className="text-xs text-fg-faint">(fixed after creation)</span> : null}
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={ownership}
          disabled={editing}
          onChange={(e) => setOwnership(e.target.checked)}
        />
        Names the owner (the target owns the source, for example "has owner")
        {editing ? <span className="text-xs text-fg-faint">(fixed after creation)</span> : null}
      </label>

      <section className="flex flex-col gap-3 rounded-md border p-3" aria-labelledby={`${ids.context}-heading`}>
        <h3 id={`${ids.context}-heading`} className="text-sm font-semibold">
          Rules
        </h3>
        <EndpointPicker
          legend="Context types"
          options={options}
          value={context}
          onChange={(next) => {
            setContext({ any: false, ids: next.ids })
            clearRule("context_types")
          }}
          lockedIds={lockedContext}
          allowAny={false}
          filter={(t) => t.is_context_capable}
          emptyText="No context-capable node types yet. Mark a node type as Context-capable to name it as a context, for example a project."
          note={
            lockedContext.length
              ? "Existing context types are locked: more can be added, but removing one needs a migration (not available yet)."
              : undefined
          }
          error={server.rules.context_types}
          id={ids.context}
          status={pickerStatus}
          onRetry={retryNodeTypes}
        />
        {symmetric ? (
          <p className="text-xs text-muted-foreground">Symmetric types have no per-end limit.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["max_per_source", "At most per source", maxSource, setMaxSource, ids.maxSource, ids.maxSourceError],
                ["max_per_target", "At most per target", maxTarget, setMaxTarget, ids.maxTarget, ids.maxTargetError],
              ] as const
            ).map(([field, text, value, setValue, inputId, errorId]) => (
              <div key={field} className="flex flex-col gap-1.5">
                <Label htmlFor={inputId}>{text}</Label>
                <Input
                  id={inputId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_PER_LIMIT}
                  step={1}
                  className="w-32"
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value)
                    clearRule(field)
                  }}
                  aria-invalid={server.rules[field] ? true : undefined}
                  aria-describedby={[ids.maxHint, server.rules[field] ? errorId : null].filter(Boolean).join(" ")}
                />
                {fieldError(errorId, server.rules[field])}
              </div>
            ))}
            <p id={ids.maxHint} className="text-xs text-muted-foreground sm:col-span-2">
              Empty = no limit. A limit can be raised or removed later, not lowered or added.
            </p>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.scope}>Scope</Label>
            <Select
              value={scope}
              onValueChange={(v) => {
                setScope(v as CardinalityScope)
                clearRule("cardinality_scope")
              }}
            >
              <SelectTrigger
                id={ids.scope}
                className="w-56"
                aria-label="Scope"
                aria-invalid={server.rules.cardinality_scope ? true : undefined}
                aria-describedby={[ids.scopeHint, server.rules.cardinality_scope ? ids.scopeError : null].filter(Boolean).join(" ")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCOPE_OPTIONS.map((o) => (
                  <SelectItem
                    key={o.value}
                    value={o.value}
                    disabled={editing && tightens(SCOPE_LOOSENING_ORDER, relationshipType.cardinality_scope, o.value)}
                  >
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id={ids.scopeHint} className="text-xs text-muted-foreground">
              Which relationships count toward a limit: all of them, those whose periods overlap, or those that also share a context.
              {editing ? ` ${LOOSEN_ONLY_HINT}` : null}
            </p>
            {fieldError(ids.scopeError, server.rules.cardinality_scope)}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.duplicates}>Duplicates</Label>
            <Select
              value={duplicates}
              onValueChange={(v) => {
                setDuplicates(v as DuplicatePolicy)
                clearRule("duplicate_policy")
              }}
            >
              <SelectTrigger
                id={ids.duplicates}
                className="w-56"
                aria-label="Duplicates"
                aria-invalid={server.rules.duplicate_policy ? true : undefined}
                aria-describedby={[ids.duplicatesHint, server.rules.duplicate_policy ? ids.duplicatesError : null].filter(Boolean).join(" ")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DUPLICATE_OPTIONS.map((o) => (
                  <SelectItem
                    key={o.value}
                    value={o.value}
                    disabled={editing && tightens(DUPLICATE_POLICY_LOOSENING_ORDER, relationshipType.duplicate_policy, o.value)}
                  >
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p id={ids.duplicatesHint} className="text-xs text-muted-foreground">
              A duplicate has the same type, ends and context, with overlapping dates. Flag saves it and marks it as a
              possible duplicate; Reject refuses to save it.
              {editing ? ` ${LOOSEN_ONLY_HINT}` : null}
            </p>
            {fieldError(ids.duplicatesError, server.rules.duplicate_policy)}
          </div>
        </div>
      </section>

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

      <MutationAlert error={mutation.error} onReload={reload} onFields={hasFieldErrors(server)} />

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
