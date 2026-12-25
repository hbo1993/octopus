import { ImportantToggle } from "@/features/graph/EventsSection"
import { localTodayIso } from "@/features/relationships/validity"
import { useNavigate } from "@tanstack/react-router"
import { useId, useMemo, useState } from "react"
import { toast } from "sonner"

import { isApiError } from "@/api/problem"
import type { Node, NodeType, PropertyDef, PropertyInput } from "@/api/types"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useMembers } from "@/features/admin/api"
import { ChannelSelect } from "@/features/channels/ChannelParts"
import { OPPORTUNITY_KEY } from "@/features/opportunities/style"
import { useNodeTypes } from "@/features/ontology/api"
import { MutationAlert } from "@/features/ontology/MutationAlert"
import { draftOf, sameValidity, toValidity, validityProblem, type Validity, type ValidityDraft } from "@/features/relationships/validity"
import { ValidityField } from "@/features/relationships/ValidityField"
import { POWER_INTEREST, type PowerInterest } from "@/features/graph/powerInterest"
import { isTeamMember } from "@/features/graph/teamMember"
import { useWorkspace } from "@/features/workspaces/api"
import { categoriesFor, useGroupCategories } from "@/features/groups/api"
import { GroupPicker } from "@/features/groups/GroupPicker"
import { MILESTONE_STATUSES, type MilestoneStatus } from "@/features/milestones/status"

import { AliasesField } from "./AliasesField"
import { sortDefs } from "./defs"
import { mapFieldErrors, useCreateNode, useNodesById, type NodeCreateBody } from "./api"
import { DuplicateWarning } from "./DuplicateWarning"
import { validateDraft, type Draft, type SaveMode } from "./draft"
import { participantsBody, type ParticipantValue } from "./participants"
import { ParticipantsField } from "./ParticipantsField"
import { PropertyField } from "./PropertyField"

export const DISPLAY_NAME_MAX = 300
export const DERIVED_NAME_HINT = "Leave blank to name it after its participants"

export function CreateEntityDialog({
  workspaceId,
  open,
  onOpenChange,
  defaultTypeKey,
}: {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultTypeKey?: string | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <CreateForm workspaceId={workspaceId} defaultTypeKey={defaultTypeKey ?? null} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function CreateForm({ workspaceId, defaultTypeKey, close }: { workspaceId: string; defaultTypeKey: string | null; close: () => void }) {
  const navigate = useNavigate()
  const types = useNodeTypes(workspaceId)
  const create = useCreateNode(workspaceId)
  const [typeKey, setTypeKey] = useState<string | null>(defaultTypeKey)
  const [displayName, setDisplayName] = useState("")
  const [startsOnInput, setStartsOn] = useState<string | null>(null)
  const startId = useId()
  const [powerInterest, setPowerInterest] = useState<PowerInterest | "">("")
  const [eventStatus, setEventStatus] = useState<"planned" | "confirmed">("planned")
  const [important, setImportant] = useState(false)
  const [channel, setChannel] = useState("")
  const channelId = useId()
  const [milestoneStatus, setMilestoneStatus] = useState<MilestoneStatus>("not_started")
  const eventStatusId = useId()
  const startErrorId = useId()
  const powerInterestId = useId()
  const [aliases, setAliases] = useState<string[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const categories = useGroupCategories(workspaceId)
  const workspace = useWorkspace(workspaceId)
  /** null = the type's default (re-applied when the type changes). */
  /** The save mode of the last submit; "Create anyway" rebuilds the body from the current form with it. */
  const [lastMode, setLastMode] = useState<SaveMode>("active")
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  /** Dates of temporal property values, by key; untouched = Unknown → Open-ended (not sent). */
  const [validities, setValidities] = useState<Record<string, ValidityDraft>>({})
  const [participants, setParticipants] = useState<ParticipantValue>({})
  /** The `participants` of the last request, so located errors (by index) map back to roles. */
  const [sentRoles, setSentRoles] = useState<string[]>([])
  const [submitted, setSubmitted] = useState(false)
  const typeId = useId()
  const nameId = useId()
  const nameErrorId = useId()
  const nameHintId = useId()

  const available = useMemo(() => (types.data ?? []).filter((t) => t.archived_at === null && t.key !== OPPORTUNITY_KEY), [types.data])
  const nodeType: NodeType | undefined = available.find((t) => t.key === typeKey)
  // A new event starts on today's date until the user picks another one (null = untouched).
  const startsOn = startsOnInput ?? (nodeType?.is_event ? localTodayIso() : "")
  // A new member of the team group (one of the team's own people) gets no power / interest.
  const showPowerInterest = Boolean(nodeType?.has_power_interest) && !isTeamMember({ id: "", groups }, workspace.data?.team_group, new Set())
  const defs = useMemo(
    () => sortDefs(nodeType?.properties ?? []),
    [nodeType],
  )
  /** The user's own field values; untouched fields show the definition's default_value (prefill only). */
  const draftFor = (def: PropertyDef): Draft => (def.key in drafts ? drafts[def.key] : ((def.default_value as Draft | null) ?? null))
  const membersQuery = useMembers(workspaceId, { enabled: defs.some((d) => d.datatype === "user_ref") })
  const members = { data: membersQuery.data, error: Boolean(membersQuery.error) }
  const memberIds = membersQuery.data?.map((m) => m.user_id)
  const [pendingMode, setPendingMode] = useState<SaveMode | null>(null)
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const touch = (k: string) => setTouched((prev) => (prev.has(k) ? prev : new Set(prev).add(k)))
  const mapped = mapFieldErrors(create.error, defs)
  const server = {
    ...mapped,
    displayName: touched.has("name") ? undefined : mapped.displayName,
    properties: Object.fromEntries(Object.entries(mapped.properties).filter(([k]) => !touched.has(`p:${k}`))),
    aliases: touched.has("aliases") ? {} : mapped.aliases,
    validity: Object.fromEntries(Object.entries(mapped.validity).filter(([k]) => !touched.has(`v:${k}`))),
    participants: touched.has("participants")
      ? {}
      : Object.fromEntries(Object.entries(mapped.participants).flatMap(([i, m]) => (sentRoles[Number(i)] ? [[sentRoles[Number(i)], m]] : []))),
  }
  const association = nodeType?.is_association ?? false
  // The server found active entities sharing a name key (409 possible_duplicate). The warning stays until the
  // type, name or aliases change, since those decide the match; other edits are kept and sent by "Create anyway".
  const duplicateError = isApiError(create.error, "confirmation_required") && create.error.code === "possible_duplicate"
  const duplicate = duplicateError && !touched.has("type") && !touched.has("name") && !touched.has("aliases")
  // Exactly the server's candidates: the 409's conflicting_ids, read by id for their names.
  const conflictingIds = duplicateError && isApiError(create.error) ? create.error.conflictingIds : []
  const candidates = useNodesById(workspaceId, conflictingIds, { enabled: duplicate })

  const trimmed = displayName.trim()
  const nameError =
    server.displayName ??
    (submitted && !trimmed && !association
      ? "A display name is required."
      : submitted && trimmed.length > DISPLAY_NAME_MAX
        ? `Use at most ${DISPLAY_NAME_MAX} characters.`
        : undefined)
  const fieldError = (key: string, draft: Draft) => {
    const def = defs.find((d) => d.key === key)
    return (def ? validateDraft(def, draft, undefined, memberIds) : undefined) ?? server.properties[key]
  }

  /** The body for the current form state, or null when client-side validation fails (errors are shown). */
  const buildBody = (mode: SaveMode): NodeCreateBody | null => {
    setSubmitted(true)
    if (!nodeType || (!trimmed && !nodeType.is_association) || trimmed.length > DISPLAY_NAME_MAX) return null
    if ((nodeType.is_event || nodeType.is_milestone) && !startsOn) return null
    if (defs.some((d) => validateDraft(d, draftFor(d), undefined, memberIds))) return null
    // Only what the form shows is sent: a kept default is the user's choice; Unknown is never sent.
    const properties: Record<string, PropertyInput> = {}
    const dates: Record<string, Validity> = {}
    for (const def of defs) {
      const draft = draftFor(def)
      if (draft !== null) properties[def.key] = draft
      const v = validities[def.key]
      if (draft !== null && def.is_temporal && v && !sameValidity(v, draftOf(null))) {
        if (validityProblem(v)) return null
        dates[def.key] = toValidity(v)
      }
    }
    const chosen = nodeType.is_association ? participantsBody(nodeType, participants) : []
    // Only values of categories that apply to the chosen type (the type may have changed since picking).
    const allowed = new Set(categoriesFor(categories.data, nodeType.id).flatMap((c) => c.values.map((v) => v.name.toLowerCase())))
    const chosenGroups = groups.filter((name) => allowed.has(name.toLowerCase()))
    const body: NodeCreateBody = {
      node_type_key: nodeType.key,
      ...(startsOn ? { starts_on: startsOn } : {}),
      ...(powerInterest && showPowerInterest ? { power_interest: powerInterest } : {}),
      ...(nodeType.is_event ? { event_status: eventStatus, ...(important ? { is_important: true } : {}), ...(channel ? { event_channel_id: channel } : {}) } : {}),
      ...(nodeType.is_milestone ? { milestone_status: milestoneStatus } : {}),
      // Blank on an association: the server derives the name from the end 1 and end 2 participants.
      ...(trimmed ? { display_name: trimmed } : {}),
      properties,
      mode,
      ...(chosen.length ? { participants: chosen } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(chosenGroups.length ? { groups: chosenGroups } : {}),
      ...(Object.keys(dates).length ? { property_validity: dates } : {}),
      // Omitted = the type default, decided by the server; only a stricter choice is sent.
    }
    return body
  }

  const submit = (mode: SaveMode) => {
    setTouched(new Set())
    create.reset()
    const body = buildBody(mode)
    if (body) send(body)
  }

  /** "Create anyway": the current form (including edits made while the warning was open), acknowledged. */
  const createAnyway = () => {
    const body = buildBody(lastMode)
    if (body) send({ ...body, acknowledge_duplicates: true })
  }

  const send = (body: NodeCreateBody) => {
    setSentRoles((body.participants ?? []).map((p) => p.role_key))
    setLastMode(body.mode)
    setPendingMode(body.mode)
    create.mutate(body, {
      onSuccess: (node: Node) => {
        toast.success(node.saved_as_draft ? `Saved ${node.display_name} as draft` : `Created ${node.display_name}`, {
          description: node.saved_as_draft ? "You can complete it later and choose Save to make it active." : undefined,
        })
        close()
        void navigate({ to: "/w/$workspaceId/entities/$nodeId", params: { workspaceId, nodeId: node.id } })
      },
      onSettled: () => setPendingMode(null),
    })
  }

  const required = defs.filter((d) => d.required_for_complete)

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit("active")
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      <DialogHeader>
        <DialogTitle>New entity</DialogTitle>
        <DialogDescription>
          Choose a type, name it, and fill in what you know. Anything you leave blank stays Unknown. Save checks required fields; Save as draft lets you finish later.
        </DialogDescription>
      </DialogHeader>

      {types.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading types…
        </p>
      ) : available.length === 0 ? (
        <p className="text-sm text-muted-foreground">No node types are available yet. An administrator needs to define one first.</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={typeId}>Type</Label>
            <Select
              value={typeKey ?? ""}
              onValueChange={(v) => {
                touch("type")
                setTypeKey(v)
                setDrafts({})
                setValidities({})
                setParticipants({})
                setSubmitted(false)
              }}
            >
              <SelectTrigger id={typeId} className="w-64" aria-required>
                <SelectValue placeholder="Choose a type" />
              </SelectTrigger>
              <SelectContent>
                {available.map((t) => (
                  <SelectItem key={t.id} value={t.key}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {submitted && !typeKey ? <p className="text-xs text-destructive">Choose a type.</p> : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>{nodeType?.is_event || nodeType?.is_milestone ? "Subject" : "Display name"}</Label>
            <Input
              id={nameId}
              value={displayName}
              onChange={(e) => {
                touch("name")
                setDisplayName(e.target.value)
              }}
              aria-required={association ? undefined : true}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={[association ? nameHintId : null, nameError ? nameErrorId : null].filter(Boolean).join(" ") || undefined}
            />
            {association ? (
              <p id={nameHintId} className="text-xs text-muted-foreground">
                {DERIVED_NAME_HINT}
              </p>
            ) : null}
            {nameError ? (
              <p id={nameErrorId} className="text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
          </div>

          {nodeType?.is_event ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor={startId}>Event date</Label>
                <Input id={startId} type="date" value={startsOn} required
                  aria-invalid={submitted && !startsOn ? true : undefined}
                  aria-describedby={submitted && !startsOn ? startErrorId : undefined}
                  onChange={(event) => setStartsOn(event.target.value)} />
                {submitted && !startsOn ? <p id={startErrorId} className="text-xs text-destructive">Give the event a date.</p> : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={eventStatusId}>Status</Label>
                <select id={eventStatusId} className="h-9 rounded-md border bg-background px-2 text-sm" value={eventStatus}
                  onChange={(event) => setEventStatus(event.target.value as "planned" | "confirmed")}>
                  <option value="planned">Planned (creates a Confirm task)</option>
                  <option value="confirmed">Confirmed (it already happened)</option>
                </select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={channelId}>Channel (optional)</Label>
                <ChannelSelect workspaceId={workspaceId} id={channelId} value={channel} onChange={setChannel} className="h-9 text-sm" />
              </div>
              <div className="flex items-center gap-1 text-sm text-muted-foreground">
                <ImportantToggle checked={important} onChange={setImportant} size="md" />
                Important (marked on the replay timeline)
              </div>
            </>
          ) : nodeType?.is_milestone ? (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor={startId}>Target date</Label>
                <Input id={startId} type="date" value={startsOn} required
                  aria-invalid={submitted && !startsOn ? true : undefined}
                  aria-describedby={submitted && !startsOn ? startErrorId : undefined}
                  onChange={(event) => setStartsOn(event.target.value)} />
                {submitted && !startsOn ? <p id={startErrorId} className="text-xs text-destructive">Give the milestone a target date.</p> : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={eventStatusId}>Status</Label>
                <select id={eventStatusId} className="h-9 rounded-md border bg-background px-2 text-sm" value={milestoneStatus}
                  onChange={(event) => setMilestoneStatus(event.target.value as MilestoneStatus)}>
                  {MILESTONE_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">Add the owner and dependencies as relationships after creating it.</p>
              </div>
            </>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor={startId}>Start date (optional)</Label>
              <Input id={startId} type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
              <p className="text-xs text-muted-foreground">Time travel uses the creation time when this is blank.</p>
            </div>
          )}

          {showPowerInterest ? (
            <div className="grid gap-1.5">
              <Label htmlFor={powerInterestId}>Power / interest (optional)</Label>
              <select id={powerInterestId} className="h-9 rounded-md border bg-background px-2 text-sm" value={powerInterest}
                onChange={(event) => setPowerInterest(event.target.value as PowerInterest | "")}>
                <option value="">Not set</option>
                {POWER_INTEREST.map((entry) => (
                  <option key={entry.key} value={entry.key}>{entry.label} ({entry.meaning.toLowerCase()})</option>
                ))}
              </select>
            </div>
          ) : null}

          {nodeType && categoriesFor(categories.data, nodeType.id).some((c) => c.id !== null) ? (
            <GroupPicker workspaceId={workspaceId} nodeTypeId={nodeType.id} value={groups} onChange={setGroups} />
          ) : null}

          {nodeType?.is_association ? (
            <ParticipantsField
              workspaceId={workspaceId}
              nodeType={nodeType}
              value={participants}
              onChange={(next) => {
                touch("participants")
                setParticipants(next)
              }}
              errors={server.participants}
            />
          ) : null}
          {nodeType ? (
            defs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{nodeType.label} has no properties defined yet.</p>
            ) : (
              <div className="divide-y rounded-lg border" aria-label={`Properties of ${nodeType.label}`}>
                {defs.map((def) => {
                  const validity = validities[def.key] ?? draftOf(null)
                  return (
                    <div key={def.id}>
                      <PropertyField workspaceId={workspaceId}
                        def={def}
                        draft={draftFor(def)}
                        onChange={(d) => {
                          touch(`p:${def.key}`)
                          setDrafts((prev) => ({ ...prev, [def.key]: d }))
                        }}
                        error={fieldError(def.key, draftFor(def))}
                        showError={submitted}
                        members={members}
                      />
                      {def.is_temporal && draftFor(def) !== null ? (
                        <div className="px-4 pb-3">
                          <ValidityField
                            label={`${def.label} validity`}
                            value={validity}
                            onChange={(next) => {
                              touch(`v:${def.key}`)
                              setValidities((prev) => ({ ...prev, [def.key]: next }))
                            }}
                            error={(submitted ? validityProblem(validity) : undefined) ?? server.validity[def.key]}
                          />
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )
          ) : null}
          <AliasesField
            value={aliases}
            onChange={(next) => {
              touch("aliases")
              setAliases(next)
            }}
            errors={server.aliases}
          />
          {required.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Required for an active record: {required.map((d) => d.label).join(", ")}. Without them, use Save as draft.
            </p>
          ) : null}
        </>
      )}

      {duplicate ? (
        <DuplicateWarning
          workspaceId={workspaceId}
          candidates={candidates.data}
          loadError={candidates.error}
          pending={create.isPending}
          onCreateAnyway={createAnyway}
        />
      ) : duplicateError ? null : (
        <MutationAlert error={create.error} onReload={() => void types.refetch()} />
      )}
      {server.other.length ? (
        <p role="alert" className="text-sm text-destructive">
          {server.other.join(" ")}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button type="button" variant="outline" disabled={create.isPending || available.length === 0} onClick={() => submit("draft")}>
          {pendingMode === "draft" ? "Saving…" : "Save as draft"}
        </Button>
        <Button type="submit" disabled={create.isPending || available.length === 0}>
          {pendingMode === "active" ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  )
}
