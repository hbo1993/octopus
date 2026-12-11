import { Link } from "@tanstack/react-router"
import { Archive, ArrowLeft, Network, Pencil, RotateCcw, Trash2 } from "lucide-react"
import { useId, useMemo, useState } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { Member, Node, NodeUpdate, ParticipantDef, PropertyDef, PropertyInput } from "@/api/types"
import { EmptyState, ErrorState, NotFoundState, PageSkeleton, PermissionDeniedState, RedirectingState } from "@/components/states/States"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { INTERNAL_ONLY_EXPLANATION, InternalOnlyTag } from "@/components/InternalOnlyTag"
import { TypeIcon } from "@/components/TypeIcon"
import { formatDateTime } from "@/lib/format"
import { useMembers } from "@/features/admin/api"
import { useEvidence } from "@/features/claims/api"
import { ClaimDetail, ClaimDetailToggle } from "@/features/claims/ClaimDetail"
import { ClaimEvidence } from "@/features/claims/ClaimEvidence"
import { ClaimHistorySection } from "@/features/claims/HistoryList"
import { EvidenceList } from "@/features/claims/EvidenceList"
import { ClaimMarks } from "@/features/claims/ClaimMarks"
import { useDisclosure } from "@/features/claims/useDisclosure"
import { useNodeTypes } from "@/features/ontology/api"
import { MutationAlert } from "@/features/ontology/MutationAlert"
import { RelationshipsSection } from "@/features/relationships/RelationshipsSection"
import { draftOf, sameValidity, toValidity, validityProblem, type Validity, type ValidityDraft } from "@/features/relationships/validity"
import { ValidityField } from "@/features/relationships/ValidityField"
import { ValidityText } from "@/features/relationships/ValidityText"
import { useWorkspace } from "@/features/workspaces/api"

import { AliasesField } from "./AliasesField"
import { mapFieldErrors, useNode, useNodeImpact, useSetNodeArchived, useUpdateNode } from "./api"
import { DISPLAY_NAME_MAX } from "./CreateEntityDialog"
import { sortDefs } from "./defs"
import { DeleteEntityDialog } from "./DeleteEntityDialog"
import { draftFromServer, entityStatus, sameDraft, validateDraft, type Draft, type SaveMode } from "./draft"
import { PropertyField } from "./PropertyField"
import { incompleteParticipantsText } from "./participants"
import { PropertyValueView } from "./PropertyValueView"

export function EntityPage({ workspaceId, nodeId }: { workspaceId: string; nodeId: string }) {
  const workspace = useWorkspace(workspaceId)
  const node = useNode(workspaceId, nodeId)
  const types = useNodeTypes(workspaceId, { includeArchived: true })

  const error = node.error ?? types.error
  if (isApiError(error, "unauthenticated")) return <RedirectingState />
  if (isApiError(node.error, "not_found")) return <NotFoundState />
  if (isApiError(node.error, "forbidden_action"))
    return <PermissionDeniedState title="You can't view this entity">Ask an administrator for access.</PermissionDeniedState>
  if (error) return <ErrorState error={error} onRetry={() => void (node.error ? node.refetch() : types.refetch())} />
  if (!node.data || !types.data) return <PageSkeleton />
  const nodeType = types.data.find((t) => t.id === node.data.type.id)

  return (
    <EntityView
      key={node.data.id}
      workspaceId={workspaceId}
      node={node.data}
      defs={sortDefs(nodeType?.properties ?? [])}
      iconKey={nodeType?.icon ?? null}
      roles={nodeType?.participants ?? []}
      canEdit={workspace.data?.role === "editor" || workspace.data?.role === "admin"}
      reload={() => void node.refetch()}
    />
  )
}

function EntityView({
  workspaceId,
  node,
  defs,
  iconKey,
  roles,
  canEdit,
  reload: refetch,
}: {
  workspaceId: string
  node: Node
  defs: PropertyDef[]
  iconKey: string | null
  /** Participant roles of an association type (empty otherwise). */
  roles: ParticipantDef[]
  canEdit: boolean
  reload: () => void
}) {
  const update = useUpdateNode(workspaceId)
  const archive = useSetNodeArchived(workspaceId)
  const [editing, setEditing] = useState(false)
  /** Only fields the user changed; everything else keeps tracking the latest server value. */
  const [edits, setEdits] = useState<Record<string, Draft>>({})
  const [nameEdit, setNameEdit] = useState<string | null>(null)
  /** null = not edited; the list replaces the stored aliases when it differs. */
  const [groupEdit, setGroupEdit] = useState<string | null>(null)
  const groups = node.groups ?? []
  const [aliasEdit, setAliasEdit] = useState<string[] | null>(null)
  /** Edited validity of temporal properties, by key; compared with the stored validity on save. */
  const [validityEdits, setValidityEdits] = useState<Record<string, ValidityDraft>>({})
  /** Marking the record Internal Only (an upgrade). The reverse is an administrator governance action. */
  const [markInternal, setMarkInternal] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const nameId = useId()
  const nameErrorId = useId()
  const claimDetail = useDisclosure()
  const reload = () => {
    update.reset()
    refetch()
  }
  const archived = node.lifecycle === "archived"
  // The archive preview: how many active relationships the server will archive with the node.
  const impact = useNodeImpact(workspaceId, node.id, { enabled: confirming && !archived })
  const cascade = impact.data?.active_relationship_count ?? 0
  const status = useMemo(() => entityStatus(node, defs), [node, defs])
  const hasUserRefs = defs.some((d) => d.datatype === "user_ref")
  const membersQuery = useMembers(workspaceId, { enabled: hasUserRefs })
  const members = { data: membersQuery.data, error: Boolean(membersQuery.error) }
  const memberIds = membersQuery.data?.map((m) => m.user_id)
  const [pendingMode, setPendingMode] = useState<SaveMode | null>(null)
  /** Fields edited since the last submit; their server errors no longer apply. */
  const [touched, setTouched] = useState<Set<string>>(new Set())
  const touch = (k: string) => setTouched((prev) => (prev.has(k) ? prev : new Set(prev).add(k)))
  const mapped = mapFieldErrors(update.error, defs)
  const server = {
    ...mapped,
    displayName: touched.has("name") ? undefined : mapped.displayName,
    properties: Object.fromEntries(Object.entries(mapped.properties).filter(([k]) => !touched.has(`p:${k}`))),
    aliases: touched.has("aliases") ? {} : mapped.aliases,
    validity: Object.fromEntries(Object.entries(mapped.validity).filter(([k]) => !touched.has(`v:${k}`))),
  }

  const validityFor = (def: PropertyDef): ValidityDraft => validityEdits[def.key] ?? draftOf(node.properties[def.key]?.validity)
  const draftFor = (def: PropertyDef): Draft => (def.key in edits ? edits[def.key] : draftFromServer(node.properties[def.key]))
  const trimmedName = (nameEdit ?? node.display_name).trim()
  const nameError =
    server.displayName ??
    (submitted && !trimmedName ? "A display name is required." : submitted && trimmedName.length > DISPLAY_NAME_MAX ? `Use at most ${DISPLAY_NAME_MAX} characters.` : undefined)

  const stopEditing = () => {
    setEditing(false)
    setEdits({})
    setNameEdit(null)
    setAliasEdit(null)
    setGroupEdit(null)
    setValidityEdits({})
    setMarkInternal(false)
    setSubmitted(false)
    setTouched(new Set())
    update.reset()
  }

  const save = (mode: SaveMode) => {
    setSubmitted(true)
    setTouched(new Set())
    const changed = defs.filter((d) => d.key in edits && !sameDraft(edits[d.key], draftFromServer(node.properties[d.key])))
    if (!trimmedName || trimmedName.length > DISPLAY_NAME_MAX) {
      document.getElementById(nameId)?.focus()
      return
    }
    if (changed.some((d) => validateDraft(d, edits[d.key], node.properties[d.key], memberIds))) return
    // Dates are sent for temporal properties that keep a value and whose validity changed.
    const datedChanges = defs.filter(
      (d) => d.is_temporal && d.key in validityEdits && draftFor(d) !== null && !sameValidity(validityEdits[d.key], draftOf(node.properties[d.key]?.validity)),
    )
    if (datedChanges.some((d) => validityProblem(validityEdits[d.key]))) return
    const body: NodeUpdate = { mode }
    if (trimmedName !== node.display_name) body.display_name = trimmedName
    if (aliasEdit !== null && !sameList(aliasEdit, node.aliases)) body.aliases = aliasEdit
    if (groupEdit !== null) {
      const labels = groupEdit.split("\n").map((label) => label.trim()).filter(Boolean)
      if (!sameList(labels, groups)) body.groups = labels
    }
    if (markInternal && node.distribution === "standard") body.distribution = "internal_only"
    if (changed.length) {
      const properties: Record<string, PropertyInput | null> = {}
      for (const d of changed) properties[d.key] = edits[d.key]
      body.properties = properties
    }
    if (datedChanges.length) {
      const dates: Record<string, Validity> = {}
      for (const d of datedChanges) dates[d.key] = toValidity(validityEdits[d.key])
      body.property_validity = dates
    }
    // Nothing to send unless the save changes the record's draft state (e.g. Save promotes a draft).
    const modeChanges = mode === "active" ? node.is_draft : !node.saved_as_draft
    if (
      body.display_name === undefined &&
      body.properties === undefined &&
      body.property_validity === undefined &&
      body.aliases === undefined &&
      body.groups === undefined &&
      body.distribution === undefined &&
      !modeChanges
    )
      return stopEditing()
    setPendingMode(mode)
    update.mutate(
      { node, body },
      {
        onSuccess: (saved) => {
          toast.success(saved.saved_as_draft ? "Saved as draft" : "Saved")
          stopEditing()
        },
        onSettled: () => setPendingMode(null),
      },
    )
  }

  const confirmArchive = () => {
    const toArchive = !archived
    archive.mutate(
      { node, archive: toArchive },
      {
        onSuccess: () => toast.success(`${node.display_name} ${toArchive ? "archived" : "restored"}`),
        onError: (e) => toast.error(errorMessage(e)),
        onSettled: () => setConfirming(false),
      },
    )
  }

  const dirty = nameEdit !== null || aliasEdit !== null || groupEdit !== null || markInternal || Object.keys(edits).length > 0 || Object.keys(validityEdits).length > 0

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-8">
      <Link
        to="/w/$workspaceId/entities"
        params={{ workspaceId }}
        className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-3.5" /> Entities
      </Link>

      <header className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-3xl font-bold tracking-tight">{node.display_name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              <TypeIcon iconKey={iconKey} className="size-3.5" />
              {node.type.label}
            </Badge>
            {status ? <Badge variant="outline">{status.label}</Badge> : null}
            {archived ? <Badge variant="outline">Archived</Badge> : null}
            {node.claim.effective_distribution === "internal_only" ? <InternalOnlyTag reasons={node.claim.effective_reasons} /> : null}
            <ClaimMarks claim={node.claim} density="compact" distribution={false} />
            <ClaimDetailToggle label={node.display_name} expanded={claimDetail.open} controls={claimDetail.id} onToggle={claimDetail.toggle} />
            <span className="text-xs text-muted-foreground">Updated {formatDateTime(node.updated_at)}</span>
          </div>
          {groups.length > 0 ? (
            <p className="mt-1.5 text-sm text-muted-foreground"><span className="font-medium text-foreground">Groups</span> {groups.join(", ")}</p>
          ) : null}
          {node.aliases.length > 0 ? (
            <p className="mt-1.5 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Also known as</span> <span>{node.aliases.join(", ")}</span>
            </p>
          ) : null}
        </div>
        {!editing ? (
          <div className="flex shrink-0 gap-2">
            {!archived ? (
              <Button asChild size="sm" variant="outline">
                <Link to="/w/$workspaceId/graph" params={{ workspaceId }} search={{ focus: node.id }}>
                  <Network aria-hidden /> Open in graph
                </Link>
              </Button>
            ) : null}
            {canEdit && !archived ? (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden /> Edit
              </Button>
            ) : null}
            {canEdit ? (
              <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
                {archived ? <RotateCcw aria-hidden /> : <Archive aria-hidden />} {archived ? "Restore" : "Archive"}
              </Button>
            ) : null}
            {canEdit ? (
              <Button size="sm" variant="outline" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden /> Delete
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>

      {claimDetail.open ? (
        <ClaimDetail
          id={claimDetail.id}
          workspaceId={workspaceId}
          claimRef={{ kind: "node", id: node.id }}
          claim={node.claim}
          ownerVersion={node.version}
          label={node.display_name}
          canEdit={canEdit}
        >
          <ClaimEvidence
            workspaceId={workspaceId}
            owner={{ kind: "node", id: node.id }}
            claimRef={{ kind: "node", id: node.id }}
            claim={node.claim}
            label={node.display_name}
            canAttach={canEdit && !archived}
          />
          <ClaimHistorySection
            workspaceId={workspaceId}
            owner={{ kind: "node", id: node.id }}
            propertyDefs={defs}
            currentClaims={Object.fromEntries([[node.id, node.claim], ...Object.values(node.properties).map((pv) => [pv.id, pv.claim] as const)])}
          />
        </ClaimDetail>
      ) : null}

      {archived ? (
        <Alert>
          <AlertDescription>
            This entity is archived and read-only.{canEdit ? " Restore it to make changes." : ""}
          </AlertDescription>
        </Alert>
      ) : null}
      {node.missing_participants.length > 0 && !archived ? (
        <Alert>
          <AlertDescription>{incompleteParticipantsText(node, roles)}</AlertDescription>
        </Alert>
      ) : null}
      {status && !editing && !archived ? (
        <Alert>
          <AlertDescription>
            {status.missing.length > 0
              ? `Incomplete: still needs ${status.missing.join(", ")}.`
              : "Saved as draft. Edit and choose Save to make it an active record."}
          </AlertDescription>
        </Alert>
      ) : null}

      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save("active")
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              value={nameEdit ?? node.display_name}
              onChange={(e) => {
                touch("name")
                setNameEdit(e.target.value)
              }}
              aria-required
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
            />
            {nameError ? (
              <p id={nameErrorId} className="text-xs text-destructive">
                {nameError}
              </p>
            ) : null}
          </div>

          <AliasesField
            value={aliasEdit ?? node.aliases}
            onChange={(next) => {
              touch("aliases")
              setAliasEdit(next)
            }}
            errors={server.aliases}
          />

          <label className="grid gap-1.5 text-sm font-medium">
            Groups
            <textarea className="min-h-16 rounded-md border bg-background p-2 font-normal" rows={3}
              value={groupEdit ?? groups.join("\n")} onChange={(event) => setGroupEdit(event.target.value)} />
            <span className="text-xs font-normal text-muted-foreground">Enter one group per line. The first group determines the graph column.</span>
          </label>

          <InternalOnlyField internal={node.distribution === "internal_only"} checked={markInternal} onChange={setMarkInternal} />

          <div className="divide-y rounded-xl border bg-card" aria-label="Properties">
            {defs.map((def) => {
              const draft = draftFor(def)
              const validity = validityFor(def)
              return (
                <div key={def.id}>
                  <PropertyField
                    def={def}
                    draft={draft}
                    stored={node.properties[def.key]}
                    onChange={(d) => {
                      touch(`p:${def.key}`)
                      setEdits((prev) => ({ ...prev, [def.key]: d }))
                    }}
                    error={(def.key in edits ? validateDraft(def, draft, node.properties[def.key], memberIds) : undefined) ?? server.properties[def.key]}
                    showError={submitted}
                    members={members}
                  />
                  {/* A temporal value carries dates; they apply only while it has a value (Unknown has no row). */}
                  {def.is_temporal && draft !== null ? (
                    <div className="px-4 pb-3">
                      <ValidityField
                        label={`${def.label} validity`}
                        value={validity}
                        onChange={(next) => {
                          touch(`v:${def.key}`)
                          setValidityEdits((prev) => ({ ...prev, [def.key]: next }))
                        }}
                        error={(submitted && def.key in validityEdits ? validityProblem(validity) : undefined) ?? server.validity[def.key]}
                      />
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <MutationAlert error={update.error} onReload={reload} />
          {isApiError(update.error, "version_conflict") ? (
            <p className="text-xs text-muted-foreground">Your unsaved changes are kept. After reloading, review the latest values and save again.</p>
          ) : null}
          {server.other.length ? (
            <p role="alert" className="text-sm text-destructive">
              {server.other.join(" ")}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="mr-auto text-xs text-muted-foreground">Save checks required fields. Save as draft lets you finish later.</p>
            <Button type="button" variant="ghost" onClick={stopEditing}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={update.isPending || (!dirty && !submitted && node.saved_as_draft)}
              onClick={() => save("draft")}
            >
              {pendingMode === "draft" ? "Saving…" : "Save as draft"}
            </Button>
            <Button type="submit" disabled={update.isPending || (!dirty && !submitted && !node.is_draft)}>
              {pendingMode === "active" ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : defs.length === 0 ? (
        <EmptyState title="No properties defined" icon={Pencil}>
          This type has no properties yet. An administrator can add them under Node types.
        </EmptyState>
      ) : (
        <div className="divide-y rounded-xl border bg-card" aria-label="Properties">
          {defs.map((def) => (
            <ReadRow
              key={def.id}
              def={def}
              value={node.properties[def.key]}
              members={membersQuery.data}
              workspaceId={workspaceId}
              nodeId={node.id}
              nodeVersion={node.version}
              canEdit={canEdit}
              archived={archived}
            />
          ))}
        </div>
      )}

      {roles.length > 0 || node.participants.length > 0 ? <ParticipantsBlock workspaceId={workspaceId} node={node} roles={roles} /> : null}

      <RelationshipsSection workspaceId={workspaceId} node={node} canEdit={canEdit} />

      <EvidenceSection workspaceId={workspaceId} node={node} defs={defs} />

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {archived
                ? `Restore ${node.display_name}?`
                : cascade > 0
                  ? `Archive ${node.display_name} and its ${cascade} relationship${cascade === 1 ? "" : "s"}?`
                  : `Archive ${node.display_name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archived
                ? "It will appear in lists again and can be edited. Relationships archived with it come back too, once the entity at their other end is active."
                : "It is hidden from lists by default and becomes read-only, and its active relationships are archived with it. Nothing is deleted, and restoring it brings them back."}
            </AlertDialogDescription>
            {!archived && impact.error ? (
              <p role="alert" className="text-sm text-destructive">
                Couldn't count its relationships. {errorMessage(impact.error)}
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={archive.isPending || (!archived && impact.isPending && !impact.error)}
              onClick={(event) => {
                event.preventDefault()
                confirmArchive()
              }}
            >
              {archive.isPending ? "Working…" : archived ? "Restore" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {canEdit ? <DeleteEntityDialog workspaceId={workspaceId} node={node} open={deleting} onOpenChange={setDeleting} /> : null}
    </div>
  )
}

/**
 * Record-level Internal Only (ADR-0002, spec §4.3): editors may mark a record Internal only. Once it is, the box
 * stays checked and disabled: changing it back to Standard is an administrator governance action, not an edit.
 */
function InternalOnlyField({ internal, checked, onChange }: { internal: boolean; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId()
  const hintId = useId()
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium">
        <input
          id={id}
          type="checkbox"
          className="size-4 accent-primary"
          checked={internal || checked}
          disabled={internal}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={hintId}
        />
        Internal only
      </label>
      <p id={hintId} className="text-xs text-muted-foreground">
        {internal ? "Only an administrator can change this back to Standard. " : ""}
        {INTERNAL_ONLY_EXPLANATION}
      </p>
    </div>
  )
}

function sameList(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * One property, read-only. A value's claim marks and `[i]` detail sit beside it; an Unknown value has no row, so it
 * has no claim (and no `[i]`). Property-value claim changes send the node's version as If-Match.
 */
function ReadRow({
  def,
  value,
  members,
  workspaceId,
  nodeId,
  nodeVersion,
  canEdit,
  archived,
}: {
  def: PropertyDef
  value: Node["properties"][string] | undefined
  members?: readonly Member[]
  workspaceId: string
  nodeId: string
  nodeVersion: number
  canEdit: boolean
  archived: boolean
}) {
  const labelId = useId()
  const detail = useDisclosure()
  return (
    <div role="group" aria-labelledby={labelId} className="grid gap-1 px-4 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span id={labelId} className="text-sm font-medium">
          {def.label}
        </span>
        {def.required_for_complete ? <Badge variant="secondary">Required</Badge> : null}
        {def.is_personal_data ? <Badge variant="outline">Personal data</Badge> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <PropertyValueView def={def} value={value} members={members} />
          {value ? (
            <>
              <ClaimMarks claim={value.claim} density="compact" />
              <ClaimDetailToggle label={def.label} expanded={detail.open} controls={detail.id} onToggle={detail.toggle} />
            </>
          ) : null}
        </div>
        {def.is_temporal && value?.validity ? <ValidityText validity={value.validity} /> : null}
      </div>
      {value && detail.open ? (
        <div className="sm:col-span-2">
          <ClaimDetail
            id={detail.id}
            workspaceId={workspaceId}
            claimRef={{ kind: "property_value", id: value.id }}
            claim={value.claim}
            ownerVersion={nodeVersion}
            label={def.label}
            canEdit={canEdit}
          >
            <ClaimEvidence
              workspaceId={workspaceId}
              owner={{ kind: "node", id: nodeId }}
              claimRef={{ kind: "property_value", id: value.id }}
              claim={value.claim}
              label={def.label}
              canAttach={canEdit && !archived}
            />
          </ClaimDetail>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Evidence on the entity and on its property values of every lifecycle (E01), newest first, each with what it
 * supports. Evidence on a replaced value stays listed, marked "on a previous value". Attaching happens from a claim's
 * detail (`[i]`), so each item names one claim.
 */
function EvidenceSection({ workspaceId, node, defs }: { workspaceId: string; node: Node; defs: PropertyDef[] }) {
  const headingId = useId()
  const evidence = useEvidence(workspaceId, { kind: "node", id: node.id })
  const labels = new Map(defs.map((d) => [d.key, d.label]))
  const count = evidence.data ? `${evidence.data.items.length}${evidence.data.truncated ? "+" : ""}` : null
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-lg font-semibold">
        {count === null ? "Evidence" : `Evidence (${count})`}
      </h2>
      {evidence.isPending ? (
        <div role="status" aria-label="Loading evidence" className="flex flex-col gap-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : evidence.error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {`Couldn't load evidence. ${errorMessage(evidence.error)}`}
            <Button size="sm" variant="outline" onClick={() => void evidence.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <EvidenceList
            items={evidence.data.items}
            targetLabel={(item) =>
              item.target.kind === "node" ? node.display_name : (labels.get(item.target.property_key ?? "") ?? item.target.property_key ?? "a property")
            }
          />
          {evidence.data.truncated ? <p className="text-xs text-muted-foreground">Showing the newest 200 items.</p> : null}
        </>
      )}
    </section>
  )
}

/**
 * The association's participants by role (plan M1.4 decision 10). Changes go through the relationships below; a
 * required role without a participant shows as Missing.
 */
function ParticipantsBlock({ workspaceId, node, roles }: { workspaceId: string; node: Node; roles: ParticipantDef[] }) {
  const headingId = useId()
  const known = new Set(roles.map((r) => r.role_key))
  const rows = [
    ...roles.map((r) => ({ key: r.role_key, label: r.label, required: r.required })),
    // A participant whose role definition is not loaded still shows, under its server label.
    ...node.participants.filter((p) => !known.has(p.role_key)).map((p) => ({ key: p.role_key, label: p.label, required: false })),
  ].filter((row, i, all) => all.findIndex((x) => x.key === row.key) === i)
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-lg font-semibold">
        Participants
      </h2>
      <dl className="divide-y rounded-xl border bg-card">
        {rows.map((row) => {
          const filled = node.participants.filter((p) => p.role_key === row.key)
          return (
            <div key={row.key} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
              <dt className="w-40 shrink-0 font-medium">{row.label}</dt>
              <dd className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1">
                {filled.length === 0 ? (
                  <span className="text-muted-foreground">{row.required ? "Missing" : "None"}</span>
                ) : (
                  filled.map((p) => (
                    <Link
                      key={p.relationship_id}
                      to="/w/$workspaceId/entities/$nodeId"
                      params={{ workspaceId, nodeId: p.node.id }}
                      className="underline underline-offset-2"
                    >
                      {p.node.display_name}
                    </Link>
                  ))
                )}
              </dd>
            </div>
          )
        })}
      </dl>
      <p className="text-xs text-muted-foreground">Change participants through the relationships below.</p>
    </section>
  )
}
