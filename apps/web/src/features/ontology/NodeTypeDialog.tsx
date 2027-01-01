import { useQueryClient } from "@tanstack/react-query"
import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { NodeType, NodeTypeUpdate } from "@/api/types"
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
import { Textarea } from "@/components/ui/textarea"
import { useGroupCategories, useUpdateGroupCategory } from "@/features/groups/api"

import {
  contextInUseMessage,
  hasFieldErrors,
  ontologyFieldErrors,
  ontologyKeys,
  useCreateNodeType,
  useRelationshipTypes,
  useUpdateNodeType,
} from "./api"
import { IconPicker } from "./IconPicker"
import { AppearanceEditor } from "./AppearanceEditor"
import { isDefaultAppearance, withDefaults, type NodeAppearance } from "@/graph/appearance"
import { MutationAlert } from "./MutationAlert"

export const ICON_UNRECOGNISED_NOTICE = "Stored icon is not supported; choose one"

type IconKey = NonNullable<NodeTypeUpdate["icon"]>

const LABEL_MAX = 120
const DESCRIPTION_MAX = 2000

export function NodeTypeDialog({
  workspaceId,
  nodeType,
  suggestedLabel,
  open,
  onOpenChange,
}: {
  workspaceId: string
  /** Present = edit mode (key is immutable). */
  nodeType?: NodeType
  suggestedLabel?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        {/* Form state lives inside the content so it resets whenever the dialog closes. */}
        <NodeTypeForm workspaceId={workspaceId} nodeType={nodeType} suggestedLabel={suggestedLabel} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function NodeTypeForm({
  workspaceId,
  nodeType,
  suggestedLabel,
  close,
}: {
  workspaceId: string
  nodeType?: NodeType
  suggestedLabel?: string
  close: () => void
}) {
  const editing = nodeType !== undefined
  const queryClient = useQueryClient()
  const create = useCreateNodeType(workspaceId)
  const update = useUpdateNodeType(workspaceId)
  const mutation = editing ? update : create
  const [label, setLabel] = useState(nodeType?.label ?? suggestedLabel ?? "")
  const [description, setDescription] = useState(nodeType?.description ?? "")
  const [color, setColor] = useState<string | null>(nodeType?.color ?? null)
  const [icon, setIcon] = useState<string | null>(nodeType?.icon ?? null)
  const [iconTouched, setIconTouched] = useState(false)
  const [appearance, setAppearance] = useState<NodeAppearance>(() => withDefaults(nodeType?.appearance))
  const [contextCapable, setContextCapable] = useState(nodeType?.is_context_capable ?? (suggestedLabel?.trim().toLowerCase() === "project"))
  const [association, setAssociation] = useState(nodeType?.is_association ?? false)
  const [powerInterest, setPowerInterest] = useState(nodeType?.has_power_interest ?? false)
  const [canHaveEvents, setCanHaveEvents] = useState(nodeType?.can_have_events ?? true)
  const [canHaveMilestones, setCanHaveMilestones] = useState(nodeType?.can_have_milestones ?? true)
  const [hasNotes, setHasNotes] = useState(nodeType?.has_notes ?? false)
  const [secondaryProperty, setSecondaryProperty] = useState(nodeType?.secondary_display_property_id ?? "")
  const categories = useGroupCategories(workspaceId)
  const updateCategory = useUpdateGroupCategory(workspaceId)
  // Category ids (null = the built-in Power & interest) the admin ticked or unticked in this dialog.
  const [categoryChoice, setCategoryChoice] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  // Events: always notes-capable and context-capable, drawn as associations; the icon follows the channel.
  const isEvent = Boolean(nodeType?.is_event)
  // The built-in Person always has power / interest, notes and a Company.
  const isPerson = Boolean(nodeType?.is_person)
  const builtIn = nodeType?.is_event ? "Built-in event type" : nodeType?.is_milestone ? "Built-in milestone type" : null
  const [errors, setErrors] = useState<{ label?: string }>({})
  const ids = {
    label: useId(),
    labelError: useId(),
    description: useId(),
    secondary: useId(),
    secondaryHint: useId(),
    icon: useId(),
    iconNotice: useId(),
    iconError: useId(),
    contextHint: useId(),
    contextError: useId(),
    associationHint: useId(),
    associationError: useId(),
    eventHint: useId(),
    eventError: useId(),
    milestoneHint: useId(),
    milestoneError: useId(),
    notesHint: useId(),
    notesError: useId(),
  }
  const server = ontologyFieldErrors(mutation.error)
  // context_type_in_use: name the blocking relationship types (archived ones count too).
  const inUseIds =
    isApiError(mutation.error, "validation_failed") && mutation.error.code === "context_type_in_use"
      ? mutation.error.conflictingIds
      : []
  const blockers = useRelationshipTypes(workspaceId, { includeArchived: true, enabled: inUseIds.length > 0 })
  const blockerNames = inUseIds.map((id) => {
    const rt = blockers.data?.find((t) => t.id === id)
    return rt ? `${rt.label}${rt.archived_at ? " (archived)" : ""}` : null
  })
  const contextError =
    inUseIds.length > 0 && blockerNames.every((n) => n !== null)
      ? contextInUseMessage(blockerNames as string[])
      : server.rules.is_context_capable

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = label.trim()
    const next: typeof errors = {}
    if (!trimmed) next.label = "A label is required."
    else if (trimmed.length > LABEL_MAX) next.label = `Use at most ${LABEL_MAX} characters.`
    setErrors(next)
    if (next.label) {
      const target = ids.label
      document.getElementById(target)?.focus()
      return
    }
    const done = async (saved: NodeType) => {
      // Categories other than Power & interest keep their own type list: update each one that changed.
      setSaving(true)
      const failed: string[] = []
      for (const category of categories.data ?? []) {
        if (!category.id) continue
        const wanted = categoryChoice[category.id]
        const has = category.node_type_ids.includes(saved.id)
        if (wanted === undefined || wanted === has) continue
        const nodeTypeIds = wanted ? [...category.node_type_ids, saved.id] : category.node_type_ids.filter((id) => id !== saved.id)
        try {
          await updateCategory.mutateAsync({ category: { id: category.id, version: category.version }, body: { node_type_ids: nodeTypeIds } })
        } catch (error) {
          failed.push(`${category.name}: ${errorMessage(error)}`)
        }
      }
      setSaving(false)
      if (failed.length) toast.error(`Saved ${saved.label}, but couldn't update ${failed.join("; ")}`)
      else toast.success(editing ? `Saved ${saved.label}` : `Created ${saved.label}`)
      close()
    }
    if (nodeType) {
      const body: NodeTypeUpdate = { label: trimmed, description: description.trim() || null, color }
      // Only a deliberate icon change is sent, so re-saving a type with an unsupported stored icon never touches it.
      if (iconTouched && (icon !== nodeType.icon || nodeType.icon_unrecognised)) body.icon = icon as IconKey | null
      if (contextCapable !== nodeType.is_context_capable) body.is_context_capable = contextCapable
      if (association !== nodeType.is_association) body.is_association = association
      if (powerInterest !== nodeType.has_power_interest) body.has_power_interest = powerInterest
      if (canHaveEvents !== nodeType.can_have_events) body.can_have_events = canHaveEvents
      if (canHaveMilestones !== nodeType.can_have_milestones) body.can_have_milestones = canHaveMilestones
      if (hasNotes !== nodeType.has_notes) body.has_notes = hasNotes
      if (JSON.stringify(appearance) !== JSON.stringify(withDefaults(nodeType.appearance)))
        body.appearance = isDefaultAppearance(appearance) ? null : appearance
      if (secondaryProperty !== (nodeType.secondary_display_property_id ?? ""))
        body.secondary_display_property_id = secondaryProperty || null
      update.mutate({ nodeType, body }, { onSuccess: (saved) => void done(saved) })
    } else {
      create.mutate(
        {
          label: trimmed,
          is_context_capable: contextCapable,
          is_association: association,
          has_power_interest: powerInterest,
          // Event and Milestone are built in: new types are ordinary types.
          is_event: false,
          is_milestone: false, is_person: false,
          can_have_events: canHaveEvents,
          can_have_milestones: canHaveMilestones,
          has_notes: hasNotes,
          ...(icon ? { icon: icon as IconKey } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(color ? { color } : {}),
          ...(isDefaultAppearance(appearance) ? {} : { appearance }),
        },
        { onSuccess: (saved) => void done(saved) },
      )
    }
  }

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.nodeTypes(workspaceId) })
    close()
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${nodeType.label}` : "New node type"}</DialogTitle>
        <DialogDescription>
          Node types describe the kinds of things in this workspace. Names and fields are yours to define.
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
        {errors.label ? (
          <p id={ids.labelError} className="text-xs text-destructive">
            {errors.label}
          </p>
        ) : null}
      </div>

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

      {nodeType ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.secondary}>Display 2 (under the name on the graph)</Label>
          <select id={ids.secondary} value={secondaryProperty}
            onChange={(event) => setSecondaryProperty(event.target.value)}
            aria-describedby={ids.secondaryHint}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-ring">
            <option value="">None: show the type name</option>
            {nodeType.properties.map((property) => (
              <option key={property.id} value={property.id}>{property.label}</option>
            ))}
          </select>
          <p id={ids.secondaryHint} className="text-xs text-muted-foreground">
            Pick one field to show under the record's label; records without a value show their type. You can also choose Display 1 and Display 2 from each field on the Node types page.
          </p>
        </div>
      ) : null}

      <AppearanceEditor
        label={label}
        color={color}
        onColorChange={setColor}
        icon={icon}
        appearance={appearance}
        onAppearanceChange={setAppearance}
        iconPicker={
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.icon}>Icon</Label>
            {editing && nodeType.icon_unrecognised && !iconTouched ? (
              <Alert id={ids.iconNotice}>
                <AlertDescription>{ICON_UNRECOGNISED_NOTICE}</AlertDescription>
              </Alert>
            ) : null}
            {isEvent ? (
              <p id={ids.icon} className="text-sm text-muted-foreground">
                Each event shows its channel’s icon (Meeting, Email…). Set the channels and their icons under Event channels on this type.
              </p>
            ) : (
              <IconPicker
                id={ids.icon}
                value={icon}
                onChange={(next) => {
                  setIcon(next)
                  setIconTouched(true)
                  if (server.icon) mutation.reset()
                }}
                invalid={Boolean(server.icon)}
                describedBy={
                  [editing && nodeType.icon_unrecognised && !iconTouched ? ids.iconNotice : null, server.icon ? ids.iconError : null]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              />
            )}
            {server.icon ? (
              <p id={ids.iconError} className="text-xs text-destructive">
                {server.icon}
              </p>
            ) : null}
          </div>
        }
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Flags</legend>
        <FlagCheckbox
          label="Context-capable"
          hint={isEvent ? "Always on for events: a relationship can name the event as its context" : "Relationships can name this as their context, for example a project"}
          checked={isEvent || contextCapable}
          disabled={isEvent}
          onChange={(next) => {
            setContextCapable(next)
            if (contextError) mutation.reset()
          }}
          hintId={ids.contextHint}
          errorId={ids.contextError}
          error={contextError}
        />
        <FlagCheckbox
          label="Association"
          hint={isEvent ? "Always on for events: an event is drawn as a link between the records it involves" : "Each item links other items in named roles, for example an assignment of a person to a project"}
          checked={isEvent || association}
          disabled={isEvent}
          onChange={(next) => {
            setAssociation(next)
            if (server.rules.is_association) mutation.reset()
          }}
          hintId={ids.associationHint}
          errorId={ids.associationError}
          error={server.rules.is_association}
        />
      </fieldset>

      {builtIn ? <p className="text-sm text-muted-foreground">{builtIn}</p> : null}
      {isPerson ? (
        <p className="text-sm text-muted-foreground">
          Built-in person type: the people who work on the engagement. It always has Power & interest, Company and notes,
          and comes with Title (shown under the name), Responsibilities, Start date and Profile.
        </p>
      ) : null}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Can have</legend>
        {builtIn ? null : <>
          <FlagCheckbox
            label="Events"
            hint="Meetings, visits and other dated events can be linked to these records"
            checked={canHaveEvents}
            onChange={setCanHaveEvents}
            hintId={ids.eventHint}
            errorId={ids.eventError}
          />
          <FlagCheckbox
            label="Milestones"
            hint="Goals with a target date can be linked to these records"
            checked={canHaveMilestones}
            onChange={setCanHaveMilestones}
            hintId={ids.milestoneHint}
            errorId={ids.milestoneError}
          />
        </>}
        <FlagCheckbox
          label="Notes"
          hint={isEvent ? "Always on for events" : isPerson ? "Always on for people" : "Entries with an author, a date and a claim type. Turning it off hides notes without deleting them"}
          checked={isEvent || isPerson || hasNotes}
          disabled={isEvent || isPerson}
          onChange={setHasNotes}
          hintId={ids.notesHint}
          errorId={ids.notesError}
        />
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Groups</legend>
        {categories.isPending ? <p role="status" className="text-xs text-muted-foreground">Loading groups…</p> : null}
        {categories.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(categories.error)}</p> : null}
        {categories.data?.map((category) => {
          const key = category.id ?? "power_interest"
          // The built-in Person always takes Power & interest and Company.
          const locked = isPerson && (category.id === null || category.built_in === "company")
          const checked = locked || (category.id === null
            ? powerInterest
            : categoryChoice[category.id] ?? (nodeType ? category.node_type_ids.includes(nodeType.id) : false))
          return (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={checked}
                disabled={locked}
                onChange={(e) => {
                  const next = e.target.checked
                  if (category.id === null) setPowerInterest(next)
                  else setCategoryChoice((previous) => ({ ...previous, [category.id as string]: next }))
                }}
              />
              {category.name}
            </label>
          )
        })}
        <p className="text-xs text-muted-foreground">
          Each record of this type can take one value in each ticked group, shown as a tag.
        </p>
      </fieldset>

      <MutationAlert error={mutation.error} onReload={reload} onFields={hasFieldErrors(server)} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending || saving}>
          {mutation.isPending || saving ? "Saving…" : editing ? "Save changes" : "Create node type"}
        </Button>
      </DialogFooter>
    </form>
  )
}

function FlagCheckbox({
  label,
  hint,
  checked,
  onChange,
  hintId,
  errorId,
  error,
  disabled = false,
}: {
  label: string
  hint: string
  disabled?: boolean
  checked: boolean
  onChange: (next: boolean) => void
  hintId: string
  errorId: string
  error?: string
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId, error ? errorId : null].filter(Boolean).join(" ")}
        />
        {label}
      </label>
      <p id={hintId} className="pl-6 text-xs text-muted-foreground">
        {hint}
      </p>
      {error ? (
        <p id={errorId} className="pl-6 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
