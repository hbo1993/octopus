import { useQueryClient } from "@tanstack/react-query"
import { useId, useRef, useState, type FormEvent } from "react"
import { toast } from "sonner"

import type { Datatype, NodeType, PropertyDef, PropertyDefUpdate } from "@/api/types"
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
import { sameDraft, validateDraft, type Draft } from "@/features/entities/draft"

import { hasFieldErrors, ontologyFieldErrors, ontologyKeys, useAddPropertyDef, useUpdatePropertyDef } from "./api"
import { buildConstraints, constraintDraftFrom, emptyConstraintDraft, sameConstraints, type ConstraintDraft } from "./constraints"
import { ConstraintsEditor } from "./ConstraintsEditor"
import {
  DATATYPES,
  datatypeLabel,
  isSelectType,
} from "./datatypes"
import { DefaultValueField } from "./DefaultValueField"
import { MutationAlert } from "./MutationAlert"
import { OptionsEditor } from "./OptionsEditor"

const LABEL_MAX = 120

export function PropertyDefDialog({
  workspaceId,
  nodeType,
  property,
  open,
  onOpenChange,
}: {
  workspaceId: string
  nodeType: NodeType
  /** Present = edit mode (key and datatype are immutable in this release). */
  property?: PropertyDef
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <PropertyForm workspaceId={workspaceId} nodeType={nodeType} property={property} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function PropertyForm({
  workspaceId,
  nodeType,
  property,
  close,
}: {
  workspaceId: string
  nodeType: NodeType
  property?: PropertyDef
  close: () => void
}) {
  const editing = property !== undefined
  const queryClient = useQueryClient()
  const add = useAddPropertyDef(workspaceId)
  const update = useUpdatePropertyDef(workspaceId)
  const mutation = editing ? update : add
  const [label, setLabel] = useState(property?.label ?? "")
  const [description, setDescription] = useState(property?.description ?? "")
  const [datatype, setDatatype] = useState<Datatype>((property?.datatype as Datatype | undefined) ?? "short_text")
  const [required, setRequired] = useState(property?.required_for_complete ?? false)
  const [temporal, setTemporal] = useState(property?.is_temporal ?? false)
  const [added, setAdded] = useState<string[]>([])
  const [deprecateKeys, setDeprecateKeys] = useState<string[]>([])
  const [constraintDraft, setConstraintDraft] = useState<ConstraintDraft>(() =>
    property ? constraintDraftFrom(property.constraints) : emptyConstraintDraft(),
  )
  const storedDefault: Draft = property?.default_value ?? null
  const [defaultDraft, setDefaultDraft] = useState<Draft>(storedDefault)
  const [submitted, setSubmitted] = useState(false)
  const [errors, setErrors] = useState<{ label?: string; options?: string }>(
    {},
  )
  const formRef = useRef<HTMLFormElement>(null)
  const ids = {
    label: useId(),
    labelError: useId(),
    datatype: useId(),
    description: useId(),
    required: useId(),
    temporal: useId(),
    temporalHint: useId(),
  }

  const selectType = isSelectType(datatype)
  const activeSaved = property?.options.filter((o) => !o.deprecated && !deprecateKeys.includes(o.key)).length ?? 0
  const built = buildConstraints(datatype, constraintDraft)
  const server = ontologyFieldErrors(mutation.error, false)
  const constraintErrors = { ...built.errors, ...server.constraints }
  // The definition as edited, so the default is entered and checked against the new constraints.
  const editedDef: PropertyDef = {
    id: property?.id ?? "new",
    key: property?.key ?? "new",
    label: label.trim() || "Default value",
    description: null,
    datatype,
    required_for_complete: false,
    is_personal_data: false,
    distribution_default: "standard",
    default_value: null,
    is_temporal: false,
    options: property?.options ?? [],
    constraints: built.constraints,
    display_order: null,
    version: property?.version ?? 0,
  }
  const defaultError = validateDraft(editedDef, defaultDraft) ?? server.default_value
  const clearServerError = (present: unknown) => {
    if (present) mutation.reset()
  }
  const changeDatatype = (next: Datatype) => {
    setDatatype(next)
    setConstraintDraft(emptyConstraintDraft())
    setDefaultDraft(null)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = label.trim()
    const next: typeof errors = {}
    if (!trimmed) next.label = "A label is required."
    else if (trimmed.length > LABEL_MAX) next.label = `Use at most ${LABEL_MAX} characters.`
    if (selectType && added.length + activeSaved === 0) next.options = "Add at least one option."
    setErrors(next)
    setSubmitted(true)
    const clientDefaultError = validateDraft(editedDef, defaultDraft)
    if (next.label || next.options) {
      const target = next.label ? ids.label : null
      if (target) document.getElementById(target)?.focus()
      return
    }
    if (Object.keys(built.errors).length > 0 || clientDefaultError) {
      // Messages are already rendered inline; move focus to the first invalid control.
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0)
      return
    }
    const done = () => {
      toast.success(editing ? `Saved ${trimmed}` : `Added ${trimmed}`)
      close()
    }
    const trimmedDescription = description.trim()
    if (property) {
      const body: Omit<PropertyDefUpdate, "confirm"> = {}
      if (trimmed !== property.label) body.label = trimmed
      if (trimmedDescription !== (property.description ?? "")) body.description = trimmedDescription || null
      if (required !== property.required_for_complete) body.required_for_complete = required
      if (added.length) body.add_options = added.map((l) => ({ label: l }))
      if (deprecateKeys.length) body.deprecate_option_keys = deprecateKeys
      const storedConstraints = buildConstraints(datatype, constraintDraftFrom(property.constraints)).constraints
      if (!sameConstraints(built.constraints, storedConstraints)) body.constraints = built.constraints
      if (!sameDraft(defaultDraft, storedDefault)) body.default_value = defaultDraft
      if (Object.keys(body).length === 0) return close()
      update.mutate(
        {
          nodeTypeId: nodeType.id,
          property,
          body: { ...body, confirm: false },
        },
        { onSuccess: done },
      )
    } else {
      add.mutate(
        {
          nodeTypeId: nodeType.id,
          body: {
            label: trimmed,
            datatype,
            required_for_complete: required,
            is_personal_data: false,
            is_temporal: temporal,
            distribution_default: "standard",
            ...(Object.keys(built.constraints).length ? { constraints: built.constraints } : {}),
            ...(defaultDraft !== null ? { default_value: defaultDraft } : {}),
            ...(trimmedDescription ? { description: trimmedDescription } : {}),
            ...(selectType ? { options: added.map((l) => ({ label: l })) } : {}),
          },
        },
        { onSuccess: done },
      )
    }
  }

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.nodeTypes(workspaceId) })
    close()
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${property.label}` : `Add property to ${nodeType.label}`}</DialogTitle>
        <DialogDescription>
          {editing
            ? "The data type is fixed. Existing values are never discarded."
            : "Properties hold facts about each item of this type."}
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.label}>Label</Label>
        <Input
          id={ids.label}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          aria-required
          aria-invalid={errors.label ? true : undefined}
          aria-describedby={errors.label ? ids.labelError : undefined}
        />
        {errors.label ? (
          <p id={ids.labelError} className="text-xs text-destructive">
            {errors.label}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.datatype}>Data type</Label>
        {editing ? (
          <p id={ids.datatype} className="text-sm">
            {datatypeLabel(datatype)}
          </p>
        ) : (
          <Select value={datatype} onValueChange={(v) => changeDatatype(v as Datatype)}>
            <SelectTrigger id={ids.datatype} className="w-56" aria-label="Data type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATATYPES.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {selectType ? (
        <OptionsEditor
          saved={property?.options}
          added={added}
          onAddedChange={setAdded}
          deprecateKeys={deprecateKeys}
          onDeprecateKeysChange={setDeprecateKeys}
          error={errors.options}
        />
      ) : null}

      <ConstraintsEditor
        datatype={datatype}
        value={constraintDraft}
        onChange={(next) => {
          setConstraintDraft(next)
          clearServerError(Object.keys(server.constraints).length)
        }}
        errors={constraintErrors}
        editing={editing}
      />

      <DefaultValueField
        def={editedDef}
        value={defaultDraft}
        onChange={(next) => {
          setDefaultDraft(next)
          clearServerError(server.default_value)
        }}
        error={defaultError}
        showError={submitted || Boolean(server.default_value)}
      />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.description}>Description (optional)</Label>
        <Textarea id={ids.description} rows={2} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={ids.required} className="flex items-center gap-2 text-sm">
          <input id={ids.required} type="checkbox" className="size-4 accent-primary" checked={required} onChange={(e) => setRequired(e.target.checked)} />
          Required for complete
        </label>
        {editing ? (
          property.is_temporal ? (
            <p className="text-sm">
              Values have validity dates <span className="text-xs text-fg-faint">(fixed after creation)</span>
            </p>
          ) : null
        ) : (
          <>
            <label htmlFor={ids.temporal} className="flex items-center gap-2 text-sm">
              <input
                id={ids.temporal}
                type="checkbox"
                className="size-4 accent-primary"
                checked={temporal}
                onChange={(e) => setTemporal(e.target.checked)}
                aria-describedby={ids.temporalHint}
              />
              Values have validity dates
            </label>
            <p id={ids.temporalHint} className="text-xs text-muted-foreground">
              Each value records when it holds, for example a job title from March 2026. Fixed after creation.
            </p>
          </>
        )}
        {editing && required && !property.required_for_complete ? (
          <Alert>
            <AlertDescription>Existing items missing this value will be marked incomplete. Nothing is deleted.</AlertDescription>
          </Alert>
        ) : null}
      </div>

      <MutationAlert error={mutation.error} onReload={reload} staleConfirmation onFields={hasFieldErrors(server)} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Saving…" : editing ? "Save changes" : "Add property"}
        </Button>
      </DialogFooter>
    </form>
  )
}
