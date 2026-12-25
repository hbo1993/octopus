import { Link } from "@tanstack/react-router"
import { Archive, CheckCheck, Pencil, Plus } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { useState, type FormEvent, type ReactNode } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { ValueChange } from "@/components/ValueChange"
import { ErrorState, NotFoundState, PageSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Page, PageHeader } from "@/components/layout/Page"
import { TypeIcon } from "@/components/TypeIcon"
import { useNodeTypes } from "@/features/ontology/api"
import type { PropertyDef, PropertyInput } from "@/api/types"
import { useMembers } from "@/features/admin/api"
import { sortDefs } from "@/features/entities/defs"
import { validateDraft, type Draft } from "@/features/entities/draft"
import { PropertyField } from "@/features/entities/PropertyField"
import { AliasesField } from "@/features/entities/AliasesField"
import { nodeQuery } from "@/features/entities/api"
import { categoriesFor, useGroupCategories } from "@/features/groups/api"
import { CategoryValueSelect } from "@/features/groups/GroupPicker"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { clientClaimLabel } from "@/features/client/api"
import { channelName, useChannelMap } from "@/features/channels/api"
import { noteFields } from "@/features/opportunities/medpicc"
import { ValidityField } from "@/features/relationships/ValidityField"
import { ValidityText } from "@/features/relationships/ValidityText"
import { draftOf, formatValidity, toValidity, validityProblem } from "@/features/relationships/validity"
import { useWorkspace } from "@/features/workspaces/api"
import { taskStatuses } from "@/features/tasks/api"
import { POWER_INTEREST, powerInterestLabel, type PowerInterest } from "@/features/graph/powerInterest"
import { formatDate } from "@/lib/format"

import { useChangeSet, useChangeSetActions, useChangeSets, type ChangeItem, type ChangeSet } from "./api"

import { differsFromGraph } from "./captureReview"

const statuses = { draft: "Awaiting review", applied: "Applied", rejected: "Rejected", undone: "Undone" }
const actions = {
  create_node: "Create entity",
  create_relationship: "Create relationship",
  rename_node: "Rename entity",
  set_node_role: "Change role",
  edit_node_fields: "Update entity",
  set_relationship_validity: "Change relationship dates",
  create_opportunity: "Create opportunity",
  update_opportunity: "Update opportunity",
  create_task: "Create task",
  create_note: "Add note",
  update_task_status: "Change task status",
  create_client_entry: "Add client entry",
  update_client_entry: "Change client entry",
}

const actionBadge = {
  new: { label: "New", Icon: Plus, color: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
  change: { label: "Change", Icon: Pencil, color: "border-orange-200 bg-orange-50 text-orange-900 dark:border-orange-800 dark:bg-orange-950 dark:text-orange-200" },
  archive: { label: "Archive", Icon: Archive, color: "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200" },
}

function ActionBadge({ kind }: { kind: keyof typeof actionBadge }) {
  const { label, Icon, color } = actionBadge[kind]
  return <Badge variant="outline" className={color}><Icon aria-hidden="true" />{label}</Badge>
}

type NodeReference = components["schemas"]["NodeRef"]

function refLabel(proposal: ChangeSet, ref: NodeReference): string {
  if (ref.kind === "node") return proposal.labels.nodes[ref.id] ?? ref.id
  const item = proposal.items.find((item) => item.id === ref.id)
  if (item?.action === "create_opportunity") return item.display_name
  return item?.action === "create_node" ? item.node.display_name || "New entity" : "New entity"
}

function field(label: string, value: ReactNode) {
  return (
    <div key={label} className="min-w-0 break-words">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

function valueChange(label: string, before: string | undefined, after: string) {
  return field(label, <ValueChange before={before} after={after} />)
}

function propertyValue(value: NonNullable<ChangeSet["labels"]["role_values"]>[string] | undefined) {
  if (value === undefined) return undefined
  if (value === null) return "Unknown"
  if (value.state === "value") return typeof value.value === "string" ? value.value : JSON.stringify(value.value)
  return value.state === "empty" ? "Empty" : "None"
}

type NodeTypeList = ReturnType<typeof useNodeTypes>["data"]

/** Events and milestones can't be created without a date: the label of the date a new one needs. */
function dateLabelFor(types: NodeTypeList, item: ChangeItem): string | undefined {
  if (item.action !== "create_node") return undefined
  const type = types?.find((t) => t.key === item.node.node_type_key)
  return type?.is_event ? "Date" : type?.is_milestone ? "Target date" : undefined
}

export function ProposalItemHeading({ workspaceId, item }: { workspaceId: string; item: ChangeItem }) {
  const types = useNodeTypes(workspaceId)
  // A new entity is titled by its type, with the type's icon: "Create Event", not "Create entity".
  const type = item.action === "create_node" ? types.data?.find((t) => t.key === item.node.node_type_key) : undefined
  const title = item.action === "create_node"
    ? `Create ${type?.label ?? item.node.node_type_key}`
    : item.action === "create_opportunity" && item.suggestion ? "Suggested opportunity" : actions[item.action]
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionBadge kind={item.action.startsWith("create_") ? "new" : "change"} />
      <h3 className="flex items-center gap-1.5 font-medium">
        {type ? <TypeIcon iconKey={type.icon} className="text-muted-foreground" /> : null}
        {title}
      </h3>
    </div>
  )
}

function SourcePassages({ passages }: { passages: string[] }) {
  if (!passages.length) return null
  return (
    <div aria-label="Source passages" className="grid gap-1">
      {passages.map((quote) => (
        <blockquote key={quote} className="wrap-anywhere whitespace-pre-wrap border-l-2 pl-2 text-xs text-muted-foreground">
          {quote}
        </blockquote>
      ))}
    </div>
  )
}

export function ProposalItemNotes({ proposal, item }: { proposal: ChangeSet; item: ChangeItem }) {
  const suggestion = item.action === "create_opportunity" ? item.suggestion : undefined
  const passages = [item.source_span?.quote, ...(item.supporting_spans ?? []).map((span) => span.quote)]
    .filter((quote): quote is string => !!quote)
  return (
    <>
      {differsFromGraph(proposal, item) ? <p className="text-xs font-semibold">Differs from the current graph</p> : null}
      {suggestion ? (
        <div className="grid gap-1 text-xs wrap-anywhere">
          <dl className="grid gap-1">
            {field("Related entity", refLabel(proposal, suggestion.topic))}
            {suggestion.sponsor ? field("Potential sponsor", refLabel(proposal, suggestion.sponsor)) : null}
          </dl>
          <p className="font-medium">Open questions</p>
          <ul className="list-disc pl-4">
            {suggestion.open_questions.map((question) => <li key={question}>{question}</li>)}
          </ul>
        </div>
      ) : null}
      <SourcePassages passages={[...new Set(passages)]} />
    </>
  )
}

export function ProposalConflicts({ proposal }: { proposal: ChangeSet }) {
  const conflicts = proposal.labels.capture_conflicts
  if (!conflicts?.length) return null
  return (
    <section aria-label="Conflicting notes" className="grid gap-2 rounded-md border p-2 text-sm wrap-anywhere">
      <h3 className="font-medium">Conflicting notes</h3>
      {conflicts.map(({ message, quotes }, index) => (
        <div key={index} className="grid gap-1">
          <p>{message}</p>
          <SourcePassages passages={[...new Set(quotes.map((span) => span.quote))]} />
        </div>
      ))}
    </section>
  )
}

export function ItemDetails({ workspaceId, proposal, item, compact = false }: {
  workspaceId: string
  proposal: ChangeSet
  item: ChangeItem
  compact?: boolean
}) {
  const nodeTypes = useNodeTypes(workspaceId)
  const channels = useChannelMap(workspaceId)
  const channelText = (id: string) => {
    const channel = channels.get(id)
    return channel ? channelName(channel) : "Unknown channel"
  }
  const data: ReactNode[] = []
  if (item.action === "create_node") {
    data.push(field("Name", item.node.display_name || "Unnamed"))
    const dateLabel = dateLabelFor(nodeTypes.data, item)
    if (dateLabel) {
      data.push(field(dateLabel, item.node.starts_on ? formatDate(item.node.starts_on)
        : <span className="text-destructive">Missing: use Edit item to add it, or untick this item</span>))
    }
    if (!compact) data.push(field("Save as", item.node.mode), field("Duplicates", item.node.acknowledge_duplicates ? "Acknowledged" : "Check"))
    if (item.node.event_channel_id) data.push(field("Channel", channelText(item.node.event_channel_id)))
    if (item.node.groups?.length) data.push(field("Groups", item.node.groups.join(", ")))
    if (item.node.power_interest) data.push(field("Power / interest", powerInterestLabel(item.node.power_interest)))
    if (item.node.aliases?.length) data.push(field("Aliases", item.node.aliases.join(", ")))
    const defs = nodeTypes.data?.find((t) => t.key === item.node.node_type_key)?.properties ?? []
    for (const [key, value] of Object.entries(item.node.properties ?? {})) {
      const def = defs.find((d) => d.key === key)
      data.push(field(def?.label ?? key, "value" in value ? propertyValue(value) ?? JSON.stringify(value.value) : value.state))
    }
    for (const [key, value] of Object.entries(item.node.property_validity ?? {})) {
      data.push(field(`${key} validity`, <ValidityText validity={value} />))
    }
  } else if (item.action === "create_relationship") {
    data.push(field("From", refLabel(proposal, item.source)), field("To", refLabel(proposal, item.target)))
    data.push(field("Type", item.relationship_type_key))
    if (item.context) data.push(field("Context", refLabel(proposal, item.context)))
    if (!compact || item.validity) data.push(field("Dates", <ValidityText validity={toValidity(draftOf(item.validity))} />))
    const overlaps = proposal.labels.overlapping_relationships?.[item.id] ?? []
    if (overlaps.length && item.source.kind === "node") {
      data.push(field("Possible duplicates",
        <div className="space-y-1">
          <p>{overlaps.length === 1 ? "An existing relationship has" : "Existing relationships have"} overlapping dates.</p>
          <ul className="space-y-1">
            {overlaps.map((id, index) => (
              <li key={id}>
                <Link className="underline" to="/w/$workspaceId/graph" params={{ workspaceId }}
                  search={{ focus: item.source.id, citation: id }}>
                  View existing relationship{overlaps.length === 1 ? "" : ` ${index + 1}`}
                </Link>
              </li>
            ))}
          </ul>
          {item.acknowledge_duplicates ? <p>Acknowledged</p> : null}
        </div>))
    } else if (item.acknowledge_duplicates) {
      data.push(field("Possible duplicates", "Acknowledged"))
    }
  } else if (item.action === "rename_node") {
    data.push(valueChange("Name", proposal.labels.nodes[item.node.id], item.display_name))
  } else if (item.action === "set_node_role") {
    data.push(field("Entity", refLabel(proposal, item.node)))
    const current = proposal.labels.role_values?.[item.node.id]
    data.push(valueChange("Role", propertyValue(current), item.role))
  } else if (item.action === "edit_node_fields") {
    const previous = proposal.labels.node_fields?.[item.node.id]
    data.push(field("Entity", refLabel(proposal, item.node)))
    if (item.display_name != null) data.push(valueChange("Name", previous?.display_name ?? undefined, item.display_name))
    if (item.groups != null) data.push(valueChange("Groups", previous?.groups?.join(", ") || "No groups", item.groups.join(", ") || "No groups"))
    if (item.event_channel_id != null) data.push(field("Channel", item.event_channel_id === "clear" ? "No channel" : channelText(item.event_channel_id)))
    if (item.power_interest != null) data.push(valueChange("Power / interest", powerInterestText(previous?.power_interest), powerInterestText(item.power_interest)))
    for (const [key, value] of Object.entries(item.properties ?? {})) {
      data.push(valueChange(key, propertyValue(previous?.properties?.[key]), propertyValue(value) ?? "Unknown"))
    }
  } else if (item.action === "create_opportunity" || item.action === "update_opportunity") {
    const previous = item.action === "update_opportunity" ? proposal.labels.opportunities?.[item.node.id] : undefined
    data.push(field("Opportunity", item.display_name))
    for (const [key, label] of noteFields) {
      const after = item.notes?.[key] ?? ""
      if (after !== (previous?.notes[key] ?? "")) data.push(valueChange(label, previous?.notes[key] || undefined, after || "Empty"))
    }
    for (const [role, label] of [["champion", "Champions"], ["economic_buyer", "Economic buyers"]] as const) {
      const before = previous?.[role].map((person) => person.display_name).join(", ") ?? ""
      const after = item[role]?.map((person) => refLabel(proposal, person)).join(", ") ?? ""
      if ((before || after) && before !== after) data.push(valueChange(label, before || undefined, after || "None"))
    }
  } else if (item.action === "create_task") {
    data.push(field("Task", item.title))
    if (item.assignee) data.push(field("Assignee", refLabel(proposal, item.assignee)))
    if (item.related) data.push(field("Related entity", refLabel(proposal, item.related)))
    if (item.due_on) data.push(field("Due", item.due_on))
  } else if (item.action === "create_note") {
    data.push(field("Entity", refLabel(proposal, item.node)))
    data.push(field("Note", item.body))
    data.push(field("Claim type", item.claim_type[0].toUpperCase() + item.claim_type.slice(1)))
    if (item.personal) data.push(field("Personal information", "Yes"))
  } else if (item.action === "create_client_entry") {
    data.push(field("Title", item.title))
    data.push(field("Text", item.body))
    data.push(field("Claim type", clientClaimLabel(item.claim_type)))
  } else if (item.action === "update_client_entry") {
    const previous = proposal.labels.client_entries?.[item.entry_id]
    if (item.title != null) data.push(valueChange("Title", previous?.title, item.title))
    else data.push(field("Entry", previous?.title ?? item.entry_id))
    if (item.body != null) data.push(valueChange("Text", previous?.body, item.body))
    if (item.claim_type != null) {
      data.push(valueChange("Claim type", previous && clientClaimLabel(previous.claim_type), clientClaimLabel(item.claim_type)))
    }
  } else if (item.action === "update_task_status") {
    const previous = proposal.labels.tasks?.[item.task_id]
    data.push(field("Task", previous?.title ?? item.task_id))
    data.push(valueChange("Status", previous && taskStatuses[previous.status], taskStatuses[item.status]))
  } else {
    data.push(field("Relationship", proposal.labels.relationships[item.relationship_id] ?? item.relationship_id))
    const previous = proposal.labels.relationship_validities?.[item.relationship_id]
    data.push(valueChange("Dates", previous && formatValidity(previous), formatValidity(item.validity)))
  }
  return <dl className="grid gap-2 text-sm sm:grid-cols-2">{data}</dl>
}

type EditableItem = Extract<ChangeItem, { action: "create_node" | "create_relationship" | "rename_node" | "set_node_role" | "set_relationship_validity" | "edit_node_fields" }>
const isEditableItem = (item: ChangeItem): item is EditableItem =>
  item.action === "create_node" || item.action === "create_relationship" || item.action === "edit_node_fields" ||
  item.action === "rename_node" || item.action === "set_node_role" || item.action === "set_relationship_validity"

const NO_VALUE = "__none__"

function PowerInterestSelect({ value, onChange }: { value: PowerInterest | undefined; onChange: (value: PowerInterest | undefined) => void }) {
  return (
    <label className="grid gap-1 text-sm">
      Power / interest
      <Select value={value ?? NO_VALUE} onValueChange={(next) => onChange(next === NO_VALUE ? undefined : next as PowerInterest)}>
        <SelectTrigger className="w-56" aria-label="Power / interest"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_VALUE}>Not set</SelectItem>
          {POWER_INTEREST.map((entry) => <SelectItem key={entry.key} value={entry.key}>{entry.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </label>
  )
}

function ItemEditor({ workspaceId, item, pending, onSave, onCancel, dateLabel, nodeTypes }: {
  workspaceId: string
  item: EditableItem
  pending: boolean
  onSave: (item: ChangeItem) => void
  onCancel: () => void
  /** "Date" or "Target date" when the new record is an event or milestone, which needs one. */
  dateLabel?: string
  nodeTypes: NodeTypeList
}) {
  const isCreate = item.action === "create_node"
  const isFields = item.action === "edit_node_fields"
  // An edit to an existing record carries no type: read the record to find its property definitions.
  const existing = useQuery({ ...nodeQuery(workspaceId, isFields ? item.node.id : ""), enabled: isFields && item.node.kind === "node" })
  const typeKey = isCreate ? item.node.node_type_key : existing.data?.type.key
  const nodeType = nodeTypes?.find((t) => t.key === typeKey)
  const proposedKeys = isFields ? Object.keys(item.properties ?? {}) : []
  const defs = sortDefs(nodeType?.properties ?? []).filter((def) => isCreate || proposedKeys.includes(def.key))
  const categories = useGroupCategories(workspaceId, isCreate || (isFields && item.groups != null))
  const groupCategories = categoriesFor(categories.data, nodeType?.id)

  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    isCreate ? { ...(item.node.properties ?? {}) } as Record<string, Draft>
      : isFields ? { ...(item.properties ?? {}) } as Record<string, Draft> : {})
  const [groups, setGroups] = useState<string[]>(isCreate ? item.node.groups ?? [] : isFields ? item.groups ?? [] : [])
  const [powerInterest, setPowerInterest] = useState<PowerInterest | undefined>(
    isCreate ? item.node.power_interest ?? undefined
      : isFields && item.power_interest && item.power_interest !== "clear" ? item.power_interest : undefined)
  const [aliases, setAliases] = useState<string[]>(isCreate ? item.node.aliases ?? [] : [])
  const [submitted, setSubmitted] = useState(false)
  const membersQuery = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const members = { data: membersQuery.data, error: Boolean(membersQuery.error) }
  const memberIds = membersQuery.data?.map((m) => m.user_id)
  const draftFor = (def: PropertyDef): Draft => drafts[def.key] ?? null
  const propertyErrors = Object.fromEntries(defs.map((def) => [def.key, validateDraft(def, draftFor(def), undefined, memberIds)]))
  const hasPropertyError = Object.values(propertyErrors).some(Boolean)
  const [startsOn, setStartsOn] = useState(isCreate ? item.node.starts_on ?? "" : "")
  const isRole = item.action === "set_node_role"
  const showsName = isCreate || item.action === "rename_node" || isRole || (isFields && item.display_name != null)
  const isText = isCreate || item.action === "rename_node" || isRole || isFields
  const [name, setName] = useState(isCreate ? item.node.display_name ?? "" : item.action === "rename_node" ? item.display_name
    : isRole ? item.role : isFields ? item.display_name ?? "" : "")
  const [validity, setValidity] = useState(draftOf(isText ? undefined : item.validity))
  const [duplicates, setDuplicates] = useState(isCreate ? item.node.acknowledge_duplicates : item.action === "create_relationship" && item.acknowledge_duplicates)
  const dateProblem = isText ? undefined : validityProblem(validity)
  const showsGroups = groupCategories.length > 0 && (isCreate || (isFields && item.groups != null))
  const showsPowerInterest = (isCreate && Boolean(nodeType?.has_power_interest)) || (isFields && item.power_interest != null)

  function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitted(true)
    if (hasPropertyError) return
    if (dateProblem || (showsName && !name.trim()) || (dateLabel && !startsOn)) return
    switch (item.action) {
      case "create_node":
        onSave({ ...item, node: {
          ...item.node, display_name: name.trim(), acknowledge_duplicates: duplicates,
          // Unknown (null) is left out, as in the New entity form; properties without a definition are kept.
          properties: Object.fromEntries(Object.entries({ ...(item.node.properties ?? {}), ...drafts })
            .filter((entry): entry is [string, PropertyInput] => entry[1] !== null)),
          groups: groups.length ? groups : undefined, aliases: aliases.length ? aliases : undefined,
          power_interest: powerInterest,
          ...(dateLabel ? { starts_on: startsOn } : {}),
        } })
        break
      case "edit_node_fields":
        onSave({
          ...item,
          ...(item.display_name != null ? { display_name: name.trim() } : {}),
          ...(item.groups != null ? { groups } : {}),
          ...(item.power_interest != null ? { power_interest: powerInterest ?? "clear" } : {}),
          // Each proposed property keeps its key; Unknown (null) clears the value, as the proposal can.
          properties: { ...(item.properties ?? {}), ...drafts },
        })
        break
      case "rename_node":
        onSave({ ...item, display_name: name.trim() })
        break
      case "set_node_role":
        onSave({ ...item, role: name.trim() })
        break
      case "create_relationship":
        onSave({ ...item, validity: toValidity(validity), acknowledge_duplicates: duplicates })
        break
      case "set_relationship_validity":
        onSave({ ...item, validity: toValidity(validity) })
        break
    }
  }

  if (isFields && existing.isPending && item.node.kind === "node") return <p role="status" className="text-sm text-muted-foreground">Loading the record…</p>

  return (
    <form className="grid gap-3 rounded-md border p-3" onSubmit={submit}>
      {showsName ? (
        <label className="grid gap-1 text-sm">
          {isRole ? "Proposed role" : "Proposed name"}
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={isRole ? 200 : 1000} required />
        </label>
      ) : null}
      {!isText ? <ValidityField label="Proposed dates" value={validity} onChange={setValidity} error={dateProblem} /> : null}
      {dateLabel ? (
        <label className="grid gap-1 text-sm">
          {dateLabel}
          <Input type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} required className="w-44" />
        </label>
      ) : null}
      {isCreate ? <AliasesField value={aliases} onChange={setAliases} /> : null}
      {showsGroups ? groupCategories.map((category) => (
        <div key={category.id} className="grid gap-1 text-sm">
          <span>{category.name}</span>
          <CategoryValueSelect category={category} value={groups} onChange={setGroups} className="w-56" />
        </div>
      )) : null}
      {showsPowerInterest ? <PowerInterestSelect value={powerInterest} onChange={setPowerInterest} /> : null}
      {defs.length ? (
        <fieldset className="grid gap-3">
          <legend className="mb-1 text-sm font-medium">Properties</legend>
          {defs.map((def) => (
            <PropertyField workspaceId={workspaceId} key={def.key} def={def} draft={draftFor(def)} members={members}
              onChange={(draft) => setDrafts((current) => ({ ...current, [def.key]: draft }))}
              error={propertyErrors[def.key]} showError={submitted} />
          ))}
        </fieldset>
      ) : null}
      {isCreate || item.action === "create_relationship" ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={duplicates} onChange={(event) => setDuplicates(event.target.checked)} />
          Allow a possible duplicate
        </label>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || Boolean(dateProblem) || Boolean(dateLabel && !startsOn)}>Save edit</Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}

function MutationError({ error, retry, proposal }: { error: unknown; retry?: () => void; proposal?: ChangeSet }) {
  if (!error) return null
  const detail = isApiError(error) ? error.detail ?? error.fieldErrors[0]?.msg : undefined
  // Name the item the apply stopped on, so the reviewer can fix or untick it.
  const index = isApiError(error) && error.itemId ? proposal?.items.findIndex((item) => item.id === error.itemId) ?? -1 : -1
  const failed = index >= 0 ? proposal?.items[index] : undefined
  const where = failed ? `Item ${index + 1}${failed.action === "create_node" ? `, ${failed.node.display_name || "Unnamed"}` : ""}: ` : ""
  return (
    <div role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      <p>{where}{detail || errorMessage(error)}</p>
      {retry ? <Button className="mt-2" size="sm" variant="outline" onClick={retry}>Reload proposal</Button> : null}
    </div>
  )
}

function StageEntity({ workspaceId, onStaged }: { workspaceId: string; onStaged: (id: string) => void }) {
  const { stage } = useChangeSetActions(workspaceId)
  const types = useNodeTypes(workspaceId)
  const [name, setName] = useState("")
  const [type, setType] = useState("")

  function submit(event: FormEvent) {
    event.preventDefault()
    const displayName = name.trim()
    if (!displayName || !type) return
    stage.mutate({
      title: `Add ${displayName}`.slice(0, 160),
      items: [{
        id: crypto.randomUUID(),
        action: "create_node",
        node: { display_name: displayName, node_type_key: type, mode: "draft", acknowledge_duplicates: false, is_important: false },
      }],
    }, { onSuccess: (proposal) => onStaged(proposal.id) })
  }

  return (
    <form className="grid gap-3 rounded-lg border p-4" onSubmit={submit}>
      <h2 className="text-base font-medium">Propose a draft entity</h2>
      <label className="grid gap-1 text-sm">
        Entity type
        <select className="h-9 rounded-md border bg-background px-2" required value={type}
          onChange={(event) => setType(event.target.value)}>
          <option value="">Select a type</option>
          {types.data?.map((nodeType) => <option key={nodeType.id} value={nodeType.key}>{nodeType.label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">
        Name
        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={1000} required />
      </label>
      <MutationError error={stage.error || types.error} />
      <Button className="justify-self-start" type="submit" disabled={!type || !name.trim() || stage.isPending}>Stage for review</Button>
    </form>
  )
}

function Review({ workspaceId, proposal, canEdit, reload }: {
  workspaceId: string
  proposal: ChangeSet
  canEdit: boolean
  reload: () => void
}) {
  const { edit, apply, undo } = useChangeSetActions(workspaceId)
  const [approved, setApproved] = useState<string[]>([])
  const [editing, setEditing] = useState<string | undefined>()
  const nodeTypes = useNodeTypes(workspaceId)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const canReview = canEdit && proposal.status === "draft"
  const pending = edit.isPending || apply.isPending || undo.isPending
  const error = edit.error || apply.error || undo.error
  const outcomes = proposal.application
  const allApproved = proposal.items.length > 0 && proposal.items.every((item) => approved.includes(item.id))

  function toggle(itemId: string, checked: boolean) {
    apply.reset()
    setApproved((ids) => checked ? [...ids, itemId] : ids.filter((id) => id !== itemId))
  }

  function reviewItems() {
    apply.mutate({ id: proposal.id, body: { fingerprint: proposal.fingerprint, approve: approved } })
  }

  function saveItem(item: ChangeItem) {
    edit.mutate({ id: proposal.id, body: {
      fingerprint: proposal.fingerprint, items: proposal.items.map((prior) => prior.id === item.id ? item : prior),
    } })
  }

  return (
    <section aria-label="Proposal review" className="grid content-start gap-4">
      <header className="space-y-2">
        <h2 className="text-lg font-semibold">{proposal.title}</h2>
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">{statuses[proposal.status]}</Badge>
        </div>
      </header>
      {proposal.reverts_id ? <Link className="text-sm underline" to="/w/$workspaceId/change-sets"
        params={{ workspaceId }} search={{ proposal: proposal.reverts_id }}>View original proposal</Link> : null}
      {proposal.undone_by_id ? <Link className="text-sm underline" to="/w/$workspaceId/change-sets"
        params={{ workspaceId }} search={{ proposal: proposal.undone_by_id }}>View undo record</Link> : null}
      <MutationError error={error} proposal={proposal} retry={isApiError(error, "version_conflict") ? () => {
        edit.reset()
        apply.reset()
        undo.reset()
        reload()
      } : undefined} />
      {canReview ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Select each change to approve. Unselected changes will be rejected.</p>
          {proposal.items.length > 1 ? (
            <div className="flex flex-wrap gap-2">
              {allApproved ? (
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => {
                  apply.reset()
                  setApproved([])
                }}>Clear selection</Button>
              ) : (
                <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => {
                  apply.reset()
                  setApproved(proposal.items.map((item) => item.id))
                }}><CheckCheck aria-hidden /> Approve all {proposal.items.length}</Button>
              )}
              {/* Long batches: apply without scrolling to the bottom. Same action as the button below. */}
              {approved.length > 0 ? (
                <Button type="button" size="sm" onClick={reviewItems} disabled={pending || editing !== undefined}>
                  Apply {approved.length} approved
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <ProposalConflicts proposal={proposal} />
      <ul className="grid gap-3">
        {proposal.items.map((item, index) => {
          const outcome = outcomes?.applied.includes(item.id) ? "Applied" : outcomes?.blocked.includes(item.id) ? "Blocked by a rejected dependency" : "Rejected"
          return (
            <li key={item.id} className="grid gap-3 rounded-md border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <ProposalItemHeading workspaceId={workspaceId} item={item} />
                {outcomes ? <Badge variant="outline">{outcome}</Badge> : null}
              </div>
              {item.rationale ? <p className="text-sm">{item.rationale}</p> : null}
              <ItemDetails workspaceId={workspaceId} proposal={proposal} item={item} />
              <ProposalItemNotes proposal={proposal} item={item} />
              {canReview ? (
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={approved.includes(item.id)} disabled={pending}
                      onChange={(event) => toggle(item.id, event.target.checked)} />
                    Approve item {index + 1}
                  </label>
                  {isEditableItem(item) ? <Button type="button" variant="ghost" size="sm" disabled={pending}
                    onClick={() => {
                      edit.reset()
                      apply.reset()
                      setEditing(item.id)
                    }}>Edit item</Button> : null}
                </div>
              ) : null}
              {canReview && editing === item.id && isEditableItem(item) ? (
                <ItemEditor key={item.id} workspaceId={workspaceId} item={item} pending={pending} onSave={saveItem}
                  onCancel={() => setEditing(undefined)} dateLabel={dateLabelFor(nodeTypes.data, item)} nodeTypes={nodeTypes.data} />
              ) : null}
            </li>
          )
        })}
      </ul>
      {outcomes?.effects.length ? (
        <div className="space-y-2 text-sm">
          <p>{outcomes.effects.length} affected {outcomes.effects.length === 1 ? "record" : "records"}</p>
          <ul className="flex flex-wrap gap-2">
            {outcomes.effects.filter((effect) => effect.kind === "node").map((effect) => (
              <li key={effect.id}>
                <Link className="underline" to="/w/$workspaceId/entities/$nodeId"
                  params={{ workspaceId, nodeId: effect.id }}>Open entity {effect.id.slice(0, 8)}</Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {canReview ? <Button type="button" onClick={reviewItems} className="justify-self-start" disabled={pending || editing !== undefined}>
        {approved.length > 0 ? `Apply ${approved.length} approved` : "Reject all"}
      </Button> : null}
      {canEdit && proposal.status === "applied" && proposal.undo_fingerprint ? (
        confirmUndo ? (
          <div className="grid gap-2 rounded-md border p-3 text-sm">
            {outcomes?.compensation.some((item) => item.action === "archive") ? <ActionBadge kind="archive" /> : null}
            <p>Undo will archive newly created records and restore prior values. Later edits can prevent undo.</p>
            <div className="flex gap-2">
              <Button type="button" disabled={pending} onClick={() => {
                if (proposal.undo_fingerprint) {
                  undo.mutate({ id: proposal.id, body: { fingerprint: proposal.undo_fingerprint } })
                }
              }}>Confirm undo</Button>
              <Button type="button" variant="outline" onClick={() => setConfirmUndo(false)}>Cancel</Button>
            </div>
          </div>
        ) : <Button type="button" variant="outline" className="justify-self-start" onClick={() => setConfirmUndo(true)}>Undo applied changes</Button>
      ) : null}
    </section>
  )
}

function SelectedProposal({ workspaceId, proposalId, canEdit }: {
  workspaceId: string
  proposalId: string
  canEdit: boolean
}) {
  const query = useChangeSet(workspaceId, proposalId)
  if (query.isPending) return <PageSkeleton />
  if (isApiError(query.error, "not_found")) return <NotFoundState />
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const proposal = query.data
  return <Review key={`${proposal.id}:${proposal.fingerprint}:${proposal.status}`} workspaceId={workspaceId}
    proposal={proposal} canEdit={canEdit} reload={() => void query.refetch()} />
}

export function ChangeSetsPage({ workspaceId, proposalId, select }: {
  workspaceId: string
  proposalId?: string
  select: (id: string) => void
}) {
  const workspace = useWorkspace(workspaceId)
  const proposals = useChangeSets(workspaceId)
  const [staging, setStaging] = useState(false)
  const canEdit = workspace.data?.role === "editor" || workspace.data?.role === "admin"

  return (
    <Page>
      <PageHeader title="Change sets" description="A change set is a batch of proposed changes to the graph, from Octopilot, an import or a colleague. Nothing changes until someone reviews it: approve the items you agree with and apply them. Applied change sets can be undone."
        actions={canEdit ? <Button size="sm" variant="outline" onClick={() => setStaging((current) => !current)}>
          {staging ? "Close proposal form" : "Propose an entity"}
        </Button> : null} />
      {staging && canEdit ? <StageEntity workspaceId={workspaceId} onStaged={(id) => {
        setStaging(false)
        select(id)
      }} /> : null}
      <div className="grid items-start gap-6 md:grid-cols-[15rem_minmax(0,1fr)]">
        {proposals.isPending ? <PageSkeleton /> : proposals.error ? (
          <ErrorState error={proposals.error} onRetry={() => void proposals.refetch()} />
        ) : proposals.data.length === 0 ? <p className="text-sm text-muted-foreground">No proposals yet.</p> : (
          <nav aria-label="Proposals" className="grid gap-1">
            {proposals.data.map((proposal) => (
              <Link key={proposal.id} to="/w/$workspaceId/change-sets" params={{ workspaceId }}
                search={{ proposal: proposal.id }}
                aria-current={proposal.id === proposalId ? "page" : undefined}
                className={`rounded-md border p-3 text-sm hover:bg-accent ${proposal.id === proposalId ? "bg-accent" : ""}`}>
                <span className="block break-words font-medium">{proposal.title}</span>
                <span className="block text-xs text-muted-foreground">{statuses[proposal.status]} · {formatDate(proposal.created_at)}</span>
              </Link>
            ))}
          </nav>
        )}
        {proposalId ? <SelectedProposal workspaceId={workspaceId} proposalId={proposalId} canEdit={canEdit} /> : null}
      </div>
    </Page>
  )
}

function powerInterestText(value: PowerInterest | "clear" | null | undefined): string {
  return value && value !== "clear" ? powerInterestLabel(value) : "Not set"
}
