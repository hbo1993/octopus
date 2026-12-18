import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { CheckCircle2, FileUp, ListTodo, Network, Pause, Play, Trash2 } from "lucide-react"
import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import { ErrorState, PageSkeleton, PermissionDeniedState } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Page, PageHeader } from "@/components/layout/Page"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"

import { DEFAULT_IMPORT_INSTRUCTIONS, MAX_INSTRUCTIONS } from "./defaultInstructions"
import { TypeIcon } from "@/components/TypeIcon"
import { IconPicker } from "@/features/ontology/IconPicker"

import { BuildingGraph } from "./BuildingGraph"
import { ImportGraphPreview } from "./ImportGraphPreview"

import {
  IMPORT_FORMATS,
  MAX_IMPORT_BYTES,
  datatypes,
  useAdvanceImport,
  useCreateGraph,
  useDeleteImport,
  useImport,
  useImports,
  useSaveProposal,
  useStartImport,
  normalizeProposal,
  type ImportRun,
  type Proposal,
  type ProposalProperty,
} from "./api"

const phaseLabels = {
  scanning: "Reading the file",
  extracting: "Reading the file",
  schema_review: "Ready to create",
  staging: "Created",
} as const

const selectClass = "h-8 rounded-md border bg-background px-2 text-sm disabled:opacity-60"

function Quote({ text }: { text?: string }) {
  if (!text) return null
  return <blockquote className="border-l-2 pl-2 text-xs text-muted-foreground wrap-anywhere">{text}</blockquote>
}

function StartImport({ workspaceId, claude, onStarted }: { workspaceId: string; claude: boolean; onStarted: (id: string) => void }) {
  const start = useStartImport(workspaceId)
  const [file, setFile] = useState<File>()
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    const dropped = event.dataTransfer.files[0]
    if (dropped && !start.isPending) setFile(dropped)
  }
  // Follows Claude's availability (which loads after the page) until the user ticks or unticks it.
  const [choice, setUseClaude] = useState<boolean | null>(null)
  const useClaude = claude && (choice ?? true)
  const [instructions, setInstructions] = useState(DEFAULT_IMPORT_INSTRUCTIONS)
  const tooLarge = file !== undefined && file.size > MAX_IMPORT_BYTES

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!file || tooLarge || start.isPending) return
    start.mutate({ file, useClaude, instructions }, { onSuccess: (run) => onStarted(run.id) })
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg border bg-card p-4">
      <div className="grid gap-1">
        <h2 className="font-semibold">Import a file</h2>
        <p className="text-sm text-muted-foreground">
          Octopus reads the file and finds the types of records, the people and records themselves, their links and the
          client&apos;s general information (such as rules of engagement). You check it once, then create it all in one go.
        </p>
      </div>
      <div className="grid gap-1.5">
        <span id="import-file-label" className="text-sm font-medium">
          File (.xlsx, .csv, .docx, .pptx, .pdf, .md or .txt, up to 10 MB)
        </span>
        <div
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
          className={`flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-4 text-sm transition-colors ${dragging ? "border-primary bg-surface-2" : "border-border"}`}
        >
          <Button type="button" size="sm" variant="outline" disabled={start.isPending}
            aria-describedby="import-file-label" onClick={() => picker.current?.click()}>
            <FileUp aria-hidden /> Choose a file
          </Button>
          <span className="min-w-0 truncate text-muted-foreground">
            {file ? file.name : "or drop it here"}
          </span>
          <input ref={picker} type="file" accept={IMPORT_FORMATS} disabled={start.isPending}
            aria-labelledby="import-file-label" className="sr-only" tabIndex={-1}
            onChange={(event) => setFile(event.currentTarget.files?.[0])} />
        </div>
      </div>
      {tooLarge ? <p role="alert" className="text-sm text-destructive">Choose a file of 10 MB or less.</p> : null}
      <div className="grid gap-2 text-sm">
        {claude ? (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={useClaude} disabled={start.isPending}
              onChange={(event) => setUseClaude(event.target.checked)} />
            Send this file to Claude to read prose. Tables are always read locally.
          </label>
        ) : (
          <p className="text-xs text-muted-foreground">
            Local mode reads tables and Entity, Link and Group lines. Configure Claude to read prose.
          </p>
        )}
      </div>
      {claude && useClaude ? (
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="import-instructions" className="text-sm font-medium">Instructions for Claude (optional)</label>
            <div className="flex gap-1">
              {instructions !== DEFAULT_IMPORT_INSTRUCTIONS ? (
                <Button type="button" size="sm" variant="ghost" disabled={start.isPending}
                  onClick={() => setInstructions(DEFAULT_IMPORT_INSTRUCTIONS)}>
                  Restore default instructions
                </Button>
              ) : null}
              {instructions ? (
                <Button type="button" size="sm" variant="ghost" disabled={start.isPending} onClick={() => setInstructions("")}>
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
          <Textarea id="import-instructions" aria-describedby="import-instructions-hint" rows={instructions ? 14 : 3}
            maxLength={MAX_INSTRUCTIONS} value={instructions} disabled={start.isPending}
            placeholder="How to model this client: which node types, properties, groups and relationships to use."
            className="font-mono text-xs" onChange={(event) => setInstructions(event.target.value)} />
          <p id="import-instructions-hint" className="text-xs text-muted-foreground">
            Claude follows these when it proposes types and reads records. Every record still has to quote the file, and
            nothing is written until you review it. {instructions.length.toLocaleString()} / {MAX_INSTRUCTIONS.toLocaleString()} characters.
          </p>
        </div>
      ) : null}
      {start.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(start.error)}</p> : null}
      <div>
        <Button type="submit" disabled={!file || tooLarge || start.isPending}>
          <FileUp aria-hidden /> {start.isPending ? "Starting…" : "Build graph"}
        </Button>
      </div>
    </form>
  )
}

function Reading({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  const advance = useAdvanceImport(workspaceId)
  const [paused, setPaused] = useState(false)
  const running = !paused && !advance.isPending && !advance.isError
  // Each step is sent once per run version, even when React runs the effect twice
  // (development strict mode); a duplicate would race the first one.
  const sent = useRef<number | null>(null)
  useEffect(() => {
    if (!running || sent.current === run.version) return
    sent.current = run.version
    advance.mutate(run, { onError: () => { sent.current = null } })
    // Each response replaces the run, so this runs once per section.
  }, [run.version, running]) // eslint-disable-line react-hooks/exhaustive-deps

  const done = Math.min(run.cursor, run.sections)
  const scanning = run.phase === "scanning"
  const found = (run.proposal?.node_types?.length ?? 0) + (run.proposal?.relationship_types?.length ?? 0)
  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-labelledby="reading-title">
      <h2 id="reading-title" className="font-semibold">
        {scanning ? "Octopus AI is designing your graph" : "Octopus AI is building your graph"}
      </h2>
      <p className="text-sm text-muted-foreground">
        {scanning
          ? "Claude reads the file and sketches the kinds of people, records and links it contains."
          : "Claude places the people and records it finds, links them, and collects the client's general information. You check everything once before it's created."}
      </p>
      {paused || advance.isError ? null : <BuildingGraph />}
      <p role="status" className="text-sm">
        Section {Math.min(done + 1, run.sections)} of {run.sections}
        {scanning ? " · designing" : " · finding people and records"}
        {scanning && found ? ` · ${found} types and links sketched so far` : ""}
        {paused ? " · paused" : ""}
      </p>
      <div role="progressbar" aria-label="Sections read" aria-valuemin={0} aria-valuemax={run.sections} aria-valuenow={done}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-linear-to-r from-[#1685EA] via-[#4B47E7] to-[#9F43D0] transition-[width] duration-700"
          style={{ width: `${run.sections ? Math.max(4, (done / run.sections) * 100) : 0}%` }} />
      </div>
      {advance.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{errorMessage(advance.error)}</p>
          <Button size="sm" variant="outline" onClick={() => advance.reset()}>Try again</Button>
        </div>
      ) : (
        <div>
          <Button size="sm" variant="outline" onClick={() => setPaused(!paused)}>
            {paused ? <><Play aria-hidden /> Resume</> : <><Pause aria-hidden /> Pause</>}
          </Button>
        </div>
      )}
    </section>
  )
}

function SchemaReview({ workspaceId, run, onDirty }: { workspaceId: string; run: ImportRun; onDirty: (dirty: boolean) => void }) {
  const save = useSaveProposal(workspaceId)
  // Local edits until they are saved; otherwise the server's current proposal.
  const [edits, setEdits] = useState<Proposal | null>(null)
  const saved = useMemo(() => normalizeProposal(run.proposal), [run.proposal])
  const draft = edits ?? saved
  const dirty = edits !== null
  const typeLabels = useMemo(() => Object.fromEntries(draft.node_types.map((n) => [n.ref, n.label])), [draft])
  const busy = save.isPending
  useEffect(() => onDirty(dirty), [dirty, onDirty])

  function change(mutate: (proposal: Proposal) => void) {
    const next = structuredClone(draft)
    mutate(next)
    setEdits(next)
  }

  function saveDraft() {
    save.mutate({ run, proposal: draft }, { onSuccess: () => setEdits(null) })
  }

  return (
    <section className="grid gap-4" aria-labelledby="schema-title">
      <div className="grid gap-1">
        <h2 id="schema-title" className="text-lg font-semibold">The kinds of records and links</h2>
        <p className="text-sm text-muted-foreground">
          Optional: untick what you don&apos;t want and rename anything that reads oddly, then save. Existing types are
          reused and keep their settings. Every proposal shows a passage from the file.
        </p>
      </div>
      {run.problems.length ? (
        <ul role="alert" className="grid gap-1 rounded-md border border-destructive/50 p-3 text-sm text-destructive">
          {run.problems.map((problem) => <li key={problem}>{problem}</li>)}
        </ul>
      ) : null}
      {draft.notes.length ? (
        <ul className="grid gap-1 text-xs text-muted-foreground">{draft.notes.map((note) => <li key={note}>{note}</li>)}</ul>
      ) : null}

      <div className="grid gap-3">
        <h3 className="font-semibold">Node types</h3>
        {draft.node_types.map((node, nodeIndex) => (
          <fieldset key={node.ref} className="grid gap-2 rounded-lg border bg-card p-3">
            <legend className="sr-only">{node.label}</legend>
            <div className="flex flex-wrap items-center gap-2">
              <input type="checkbox" aria-label={`Include ${node.label}`} checked={node.include} disabled={busy}
                onChange={(event) => change((p) => { p.node_types[nodeIndex].include = event.target.checked })} />
              <Input aria-label="Node type label" className="h-8 w-56" value={node.label} maxLength={120}
                disabled={busy || Boolean(node.existing_key)}
                onChange={(event) => change((p) => { p.node_types[nodeIndex].label = event.target.value })} />
              <Badge variant={node.existing_key ? "secondary" : "outline"}>{node.existing_key ? "Existing type" : "New type"}</Badge>
              {node.ref === "opportunity" ? <Badge variant="outline">Opportunity with MEDPICC</Badge> : null}
              {!node.existing_key ? (
                <>
                  <label htmlFor={`import-icon-${node.ref}`} className="sr-only">Icon for {node.label}</label>
                  <div className="shrink-0">
                    <IconPicker id={`import-icon-${node.ref}`} value={node.icon ?? null}
                      onChange={(icon) => change((p) => { p.node_types[nodeIndex].icon = icon })} />
                  </div>
                  <label className="flex items-center gap-1 text-xs" title="For people who take part in the work, not for projects, organizations or other things">
                    <input type="checkbox" checked={node.has_power_interest ?? false} disabled={busy}
                      onChange={(event) => change((p) => { p.node_types[nodeIndex].has_power_interest = event.target.checked })} />
                    Power / interest
                  </label>
                  <label className="flex items-center gap-1 text-xs">
                    <input type="checkbox" checked={node.has_notes ?? false} disabled={busy}
                      onChange={(event) => change((p) => { p.node_types[nodeIndex].has_notes = event.target.checked })} />
                    Notes
                  </label>
                  {/* Built-in kinds: one type each per workspace, so they are not chosen here. */}
                  {node.is_event ? <Badge variant="outline" title="Dated occurrences, hidden on the graph until shown">Built-in: events</Badge> : null}
                  {node.is_milestone ? <Badge variant="outline" title="Goals with a target date">Built-in: milestones</Badge> : null}
                  {node.ref === "opportunity" ? <Badge variant="outline" title="Potential sales or new work, with MEDPICC">Built-in: opportunities</Badge> : null}
                  {node.properties.length ? (
                    <select aria-label={`Second line under ${node.label} names`} className={selectClass} disabled={busy}
                      value={node.subtitle_ref ?? ""}
                      onChange={(event) => change((p) => { p.node_types[nodeIndex].subtitle_ref = event.target.value || null })}>
                      <option value="">No second line</option>
                      {node.properties.filter((prop) => prop.include).map((prop) => (
                        <option key={prop.ref} value={prop.ref}>Show {prop.label} under the name</option>
                      ))}
                    </select>
                  ) : null}
                </>
              ) : null}
              <span className="text-xs text-muted-foreground">{node.mentions} in the file</span>
            </div>
            <Quote text={node.evidence[0]?.quote} />
            {node.properties.length ? (
              <table className="w-full text-sm">
                <caption className="sr-only">Properties of {node.label}</caption>
                <thead className="text-left text-xs text-muted-foreground">
                  <tr><th className="w-8 font-normal">Use</th><th className="font-normal">Property</th><th className="font-normal">Type</th><th className="font-normal">Details</th></tr>
                </thead>
                <tbody>
                  {node.properties.map((prop, propIndex) => {
                    const fixed = Boolean(prop.existing_key) || Boolean(prop.medpicc)
                    const update = (mutate: (target: ProposalProperty) => void) =>
                      change((p) => { mutate(p.node_types[nodeIndex].properties[propIndex]) })
                    return (
                      <tr key={prop.ref} className="border-t align-top">
                        <td className="py-1.5">
                          <input type="checkbox" aria-label={`Include ${prop.label}`} checked={prop.include} disabled={busy}
                            onChange={(event) => update((target) => { target.include = event.target.checked })} />
                        </td>
                        <td className="py-1.5 pr-2">
                          <Input aria-label="Property label" className="h-8" value={prop.label} maxLength={120} disabled={busy || Boolean(prop.existing_key)}
                            onChange={(event) => update((target) => { target.label = event.target.value })} />
                          {prop.examples.length ? <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">e.g. {prop.examples.join(", ")}</p> : null}
                        </td>
                        <td className="py-1.5 pr-2">
                          <select aria-label={`Type of ${prop.label}`} className={selectClass} value={prop.datatype} disabled={busy || fixed}
                            onChange={(event) => update((target) => { target.datatype = event.target.value as keyof typeof datatypes })}>
                            {Object.entries(datatypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                          </select>
                        </td>
                        <td className="grid gap-1 py-1.5 text-xs">
                          {prop.medpicc ? <Badge variant="outline">MEDPICC: {prop.medpicc.replace("_", " ")}</Badge> : null}
                          {prop.existing_key ? <Badge variant="secondary">Existing property</Badge> : null}
                          {(prop.datatype === "single_select" || prop.datatype === "multi_select") && !fixed ? (
                            <Input aria-label={`Options for ${prop.label}`} className="h-8" value={prop.options.join(", ")} disabled={busy}
                              onChange={(event) => update((target) => {
                                target.options = event.target.value.split(",").map((o) => o.trim()).filter(Boolean)
                              })} />
                          ) : null}
                          {prop.datatype === "money" && !fixed ? (
                            <Input aria-label={`Currency for ${prop.label}`} className="h-8 w-24" value={prop.currency ?? ""} maxLength={3}
                              placeholder="CHF" disabled={busy}
                              onChange={(event) => update((target) => { target.currency = event.target.value.toUpperCase() || null })} />
                          ) : null}
                          {!fixed ? (
                            <label className="flex items-center gap-1">
                              <input type="checkbox" checked={prop.is_personal_data ?? false} disabled={busy}
                                onChange={(event) => update((target) => { target.is_personal_data = event.target.checked })} />
                              Personal data
                            </label>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : null}
          </fieldset>
        ))}
      </div>

      {draft.relationship_types.length ? (
        <div className="grid gap-3">
          <h3 className="font-semibold">Relationship types</h3>
          {draft.relationship_types.map((rel, relIndex) => {
            const fixed = Boolean(rel.existing_key) || Boolean(rel.medpicc)
            const endpoints = (side: "source_refs" | "target_refs") => (
              <fieldset className="flex flex-wrap gap-x-3 gap-y-1 text-xs" disabled={busy || fixed}>
                <legend className="mb-1 text-muted-foreground">{side === "source_refs" ? "From" : "To"}</legend>
                {draft.node_types.map((node) => (
                  <label key={node.ref} className="flex items-center gap-1">
                    <input type="checkbox" checked={rel[side].includes(node.ref)}
                      onChange={(event) => change((p) => {
                        const target = p.relationship_types[relIndex]
                        const current = target[side]
                        target[side] = event.target.checked ? [...current, node.ref] : current.filter((r) => r !== node.ref)
                      })} />
                    {node.label}
                  </label>
                ))}
              </fieldset>
            )
            return (
              <fieldset key={rel.ref} className="grid gap-2 rounded-lg border bg-card p-3">
                <legend className="sr-only">{rel.forward_label}</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <input type="checkbox" aria-label={`Include ${rel.forward_label}`} checked={rel.include} disabled={busy}
                    onChange={(event) => change((p) => { p.relationship_types[relIndex].include = event.target.checked })} />
                  <span className="text-sm">{rel.source_refs.map((r) => typeLabels[r] ?? r).join(", ")}</span>
                  <Input aria-label="Forward label" className="h-8 w-44" value={rel.forward_label} maxLength={120} disabled={busy || fixed}
                    onChange={(event) => change((p) => { p.relationship_types[relIndex].forward_label = event.target.value })} />
                  <span className="text-sm">{rel.target_refs.map((r) => typeLabels[r] ?? r).join(", ")}</span>
                  {rel.medpicc ? <Badge variant="outline">MEDPICC: {rel.medpicc.replace("_", " ")}</Badge> : null}
                  {rel.existing_key ? <Badge variant="secondary">Existing type</Badge> : null}
                  <span className="text-xs text-muted-foreground">{rel.mentions} in the file</span>
                </div>
                {!fixed ? (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={rel.is_symmetric ?? false} disabled={busy}
                        onChange={(event) => change((p) => { p.relationship_types[relIndex].is_symmetric = event.target.checked })} />
                      Reads the same both ways
                    </label>
                    {!rel.is_symmetric ? (
                      <label className="flex items-center gap-2">
                        Inverse label
                        <Input className="h-8 w-44" value={rel.inverse_label ?? ""} maxLength={120} disabled={busy}
                          onChange={(event) => change((p) => { p.relationship_types[relIndex].inverse_label = event.target.value || null })} />
                      </label>
                    ) : null}
                  </div>
                ) : null}
                {!fixed ? <div className="grid gap-2 sm:grid-cols-2">{endpoints("source_refs")}{endpoints("target_refs")}</div> : null}
                <Quote text={rel.evidence[0]?.quote} />
              </fieldset>
            )
          })}
        </div>
      ) : null}

      {draft.groups.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Groups</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {draft.groups.map((group, groupIndex) => (
              <li key={group.ref} className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2">
                <input type="checkbox" aria-label={`Include ${group.name}`} checked={group.include} disabled={busy}
                  onChange={(event) => change((p) => { p.groups[groupIndex].include = event.target.checked })} />
                <Input aria-label="Group name" className="h-8 w-40" value={group.name} maxLength={80} disabled={busy || Boolean(group.exists)}
                  onChange={(event) => change((p) => { p.groups[groupIndex].name = event.target.value })} />
                <select aria-label={`Layout for ${group.name}`} className={selectClass} value={group.orientation} disabled={busy || Boolean(group.exists)}
                  onChange={(event) => change((p) => { p.groups[groupIndex].orientation = event.target.value as "vertical" | "horizontal" })}>
                  <option value="vertical">Column</option>
                  <option value="horizontal">Row</option>
                </select>
                {group.exists ? <Badge variant="secondary">Existing</Badge> : null}
                <span className="text-xs text-muted-foreground">{group.mentions} records</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {dirty || save.isError ? (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background py-3">
          <Button disabled={!dirty || busy} onClick={() => saveDraft()}>{busy ? "Saving…" : "Save changes"}</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setEdits(null)}>Discard</Button>
          {save.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
        </div>
      ) : null}
    </section>
  )
}

const statusLabels = { existing: "Already in the graph", new: "New", waiting: "Needs an answer", not_in_schema: "Type not selected" } as const

function CreatePanel({ workspaceId, run, admin, schemaDirty }: { workspaceId: string; run: ImportRun; admin: boolean; schemaDirty: boolean }) {
  const create = useCreateGraph(workspaceId)
  const workspace = useWorkspace(workspaceId)
  const self = workspace.data?.self_node ?? null
  const people = run.people ?? []
  const [me, setMe] = useState<string>(run.suggested_me ?? "new")
  const tasks = run.tasks ?? []
  const newRecords = run.records.filter((r) => r.status === "new").length
  const needsAdmin = run.schema_changes > 0 && !admin
  const meId = useId()
  return (
    <section className="grid gap-4 rounded-lg border bg-card p-4" aria-labelledby="create-title">
      <div className="grid gap-1">
        <h2 id="create-title" className="text-lg font-semibold">Ready to create your graph</h2>
        <p className="text-sm text-muted-foreground">
          Octopus found {newRecords} new {newRecords === 1 ? "record" : "records"}, {(run.links ?? []).length}{" "}
          {(run.links ?? []).length === 1 ? "link" : "links"} and {(run.client_entries ?? []).length} client{" "}
          {(run.client_entries ?? []).length === 1 ? "entry" : "entries"}. Check the tabs below if you like, then create
          everything in one go. Each step is kept in Change sets, so you can undo it.
        </p>
      </div>
      {self ? (
        <p className="text-sm">Tasks for anything missing will be assigned to you ({self.display_name}).</p>
      ) : (
        <div className="grid gap-1.5">
          <label htmlFor={meId} className="text-sm font-medium">Which of these people is you?</label>
          <select id={meId} className={`${selectClass} h-9 w-full max-w-sm`} value={me} onChange={(event) => setMe(event.target.value)}>
            <option value="new">I&apos;m not in this file: add me as a new person</option>
            {people.map((person) => <option key={person.key} value={person.key}>{person.name}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">Tasks for anything missing are assigned to you.</p>
        </div>
      )}
      {tasks.length ? (
        <div className="grid gap-1.5">
          <h3 className="flex items-center gap-1.5 text-sm font-medium"><ListTodo className="size-4" aria-hidden /> Tasks Octopus will create for you</h3>
          <ul className="grid gap-1 text-sm">
            {tasks.slice(0, 8).map((task) => <li key={task} className="text-muted-foreground">{task}</li>)}
          </ul>
          {tasks.length > 8 ? <p className="text-xs text-muted-foreground">and {tasks.length - 8} more</p> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={create.isPending || needsAdmin || schemaDirty}
          onClick={() => create.mutate({ run, me: self ? null : me })}>
          <Network aria-hidden /> {create.isPending ? "Creating your graph…" : "Create graph"}
        </Button>
        {needsAdmin ? <p className="text-sm text-muted-foreground">This file adds new types: an administrator must create it.</p> : null}
        {schemaDirty ? <p className="text-sm text-muted-foreground">Save or discard your schema changes first.</p> : null}
        {create.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(create.error)}</p> : null}
      </div>
      {create.isPending ? <BuildingGraph /> : null}
    </section>
  )
}

function Resume({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  const create = useCreateGraph(workspaceId)
  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-labelledby="resume-title">
      <h2 id="resume-title" className="text-lg font-semibold">Creating your graph stopped part-way</h2>
      <p className="text-sm">
        What was created so far is kept. Continue to create the rest and add the tasks; nothing is created twice.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={create.isPending} onClick={() => create.mutate({ run, me: null })}>
          <Network aria-hidden /> {create.isPending ? "Creating your graph…" : "Continue creating"}
        </Button>
        {create.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(create.error)}</p> : null}
      </div>
    </section>
  )
}

function Done({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  const created = run.created
  const parts = created ? [
    [created.records, "record", "records"],
    [created.links, "link", "links"],
    [created.client_entries, "client entry", "client entries"],
    [created.notes, "note", "notes"],
  ].filter(([count]) => Number(count) > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`) : []
  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-labelledby="done-title">
      <h2 id="done-title" className="flex items-center gap-2 text-lg font-semibold">
        <CheckCircle2 className="size-5 text-emerald-600" aria-hidden /> Your graph is ready
      </h2>
      <p className="text-sm">
        {parts.length ? `Created ${parts.join(", ")}.` : "Everything in this file was already in the graph."}
        {created?.tasks ? ` ${created.tasks} ${created.tasks === 1 ? "task lists" : "tasks list"} what the file left missing.` : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button asChild><Link to="/w/$workspaceId/graph" params={{ workspaceId }}><Network aria-hidden /> Open the graph</Link></Button>
        {created?.tasks ? (
          <Button asChild variant="outline"><Link to="/w/$workspaceId/tasks" params={{ workspaceId }}><ListTodo aria-hidden /> See your tasks</Link></Button>
        ) : null}
      </div>
    </section>
  )
}

type TabId = "client" | "schema" | "entities"
const TABS: { id: TabId; label: string }[] = [
  { id: "client", label: "Client" },
  { id: "schema", label: "Schema" },
  { id: "entities", label: "Entities" },
]

function Tabs({ active, onChange, counts }: { active: TabId; onChange: (tab: TabId) => void; counts: Partial<Record<TabId, number>> }) {
  function onKeyDown(event: React.KeyboardEvent) {
    const index = TABS.findIndex((t) => t.id === active)
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = TABS[(index + step + TABS.length) % TABS.length]
    onChange(next.id)
    document.getElementById(`import-tab-${next.id}`)?.focus()
  }
  return (
    <div role="tablist" aria-label="Import results" className="flex gap-1 border-b" onKeyDown={onKeyDown}>
      {TABS.map((tab) => (
        <button key={tab.id} id={`import-tab-${tab.id}`} type="button" role="tab" aria-selected={active === tab.id}
          aria-controls={`import-panel-${tab.id}`} tabIndex={active === tab.id ? 0 : -1} onClick={() => onChange(tab.id)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${active === tab.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          {tab.label}
          {counts[tab.id] !== undefined ? <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">{counts[tab.id]}</span> : null}
        </button>
      ))}
    </div>
  )
}

function Waiting({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{children}</p>
}

const claimLabels: Record<string, string> = { fact: "Fact", observation: "Observation", assumption: "Assumption", proposal: "Proposal" }

function ClientTab({ run }: { run: ImportRun }) {
  if (run.phase === "scanning" || run.phase === "extracting") {
    return <Waiting>The client&apos;s general information (overview, goals, rules of engagement, priorities) appears here once Claude has read the file.</Waiting>
  }
  const entries = run.client_entries ?? []
  if (!entries.length) return <Waiting>Claude found no general client information in this file.</Waiting>
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        {run.phase === "staging" ? "These are now entries in the Client tab." : "These become entries in the Client tab. A title that already exists there is skipped."}
      </p>
      <ul className="grid gap-2">
        {entries.map((entry) => (
          <li key={entry.title} className="grid gap-1.5 rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium">{entry.title}</h3>
              <Badge variant="outline">{claimLabels[entry.claim_type] ?? entry.claim_type}</Badge>
            </div>
            <p className="text-sm whitespace-pre-wrap">{entry.text}</p>
            <Quote text={entry.quote} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function SchemaSummary({ run }: { run: ImportRun }) {
  const proposal = normalizeProposal(run.proposal)
  const types = proposal.node_types.filter((n) => n.include)
  const labels = Object.fromEntries(proposal.node_types.map((n) => [n.ref, n.label]))
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">The schema is created. Change it later under Admin, Node types.</p>
      <div className="grid gap-2">
        <h3 className="font-semibold">Node types</h3>
        <ul className="grid gap-2">
          {types.map((node) => {
            const subtitle = node.properties.find((p) => p.ref === node.subtitle_ref)
            return (
              <li key={node.ref} className="grid gap-1 rounded-lg border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <TypeIcon iconKey={node.icon} className="text-muted-foreground" />
                  <span className="font-medium">{node.label}</span>
                  {node.is_event ? <Badge variant="outline">Event</Badge> : null}
                  {node.is_milestone ? <Badge variant="outline">Milestone</Badge> : null}
                  {node.has_notes ? <Badge variant="outline">Notes</Badge> : null}
                  {node.has_power_interest ? <Badge variant="outline">Power / interest</Badge> : null}
                  {subtitle ? <span className="text-xs text-muted-foreground">Shows {subtitle.label} under the name</span> : null}
                </div>
                {node.properties.some((p) => p.include) ? (
                  <p className="text-xs text-muted-foreground">{node.properties.filter((p) => p.include).map((p) => p.label).join(", ")}</p>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
      {proposal.relationship_types.some((r) => r.include) ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Relationship types</h3>
          <ul className="grid gap-1 text-sm">
            {proposal.relationship_types.filter((r) => r.include).map((rel) => (
              <li key={rel.ref}>
                {rel.source_refs.map((r) => labels[r] ?? r).join(", ")} <span className="font-medium">{rel.forward_label}</span>{" "}
                {rel.target_refs.map((r) => labels[r] ?? r).join(", ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {proposal.groups.some((g) => g.include) ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Groups</h3>
          <p className="text-sm">{proposal.groups.filter((g) => g.include).map((g) => g.name).join(", ")}</p>
        </div>
      ) : null}
    </div>
  )
}

function SchemaTab({ workspaceId, run, onDirty }: { workspaceId: string; run: ImportRun; onDirty: (dirty: boolean) => void }) {
  if (run.phase === "scanning") return <Waiting>Claude is reading the file to propose node types, relationships and groups.</Waiting>
  if (run.phase === "schema_review") return <SchemaReview key={run.id} workspaceId={workspaceId} run={run} onDirty={onDirty} />
  return <SchemaSummary run={run} />
}

function EntitiesTab({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  if (run.phase === "scanning" || run.phase === "extracting") {
    return <Waiting>People, records and their links appear here as a graph once Claude has read the file.</Waiting>
  }
  if (!run.records.length) return <Waiting>No records were found in this file.</Waiting>
  return (
    <div className="grid gap-4">
      <ImportGraphPreview records={run.records} links={run.links ?? []} />
      {run.records.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Records found</h3>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-muted text-left text-xs">
                <tr><th className="p-2 font-medium">Name</th><th className="p-2 font-medium">Type</th><th className="p-2 font-medium">Status</th><th className="p-2 font-medium">Also called</th><th className="p-2 font-medium">Values</th></tr>
              </thead>
              <tbody>
                {run.records.map((record) => (
                  <tr key={`${record.type_label}:${record.name}`} className="border-t">
                    <td className="p-2">
                      {record.node_id ? (
                        <Link className="underline underline-offset-2" to="/w/$workspaceId/entities/$nodeId"
                          params={{ workspaceId, nodeId: record.node_id }}>{record.name}</Link>
                      ) : record.name}
                    </td>
                    <td className="p-2">{record.type_label}</td>
                    <td className="p-2"><Badge variant={record.status === "existing" ? "secondary" : "outline"}>{statusLabels[record.status]}</Badge></td>
                    <td className="p-2 text-xs">{record.aliases.join(", ")}</td>
                    <td className="p-2 text-xs">
                      {record.values}
                      {record.conflicts.length ? <span className="text-muted-foreground"> · differing values kept from the first mention</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function RunView({ workspaceId, runId, admin, close }: { workspaceId: string; runId: string; admin: boolean; close: () => void }) {
  const run = useImport(workspaceId, runId)
  const [picked, setTab] = useState<TabId | null>(null)
  const [schemaDirty, setSchemaDirty] = useState(false)
  if (run.isPending) return <PageSkeleton />
  if (run.isError) return <ErrorState error={run.error} onRetry={() => void run.refetch()} />
  const data = run.data
  const read = data.phase === "schema_review" || data.phase === "staging"
  const tab: TabId = picked ?? "entities"
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={close}>All imports</Button>
        <h2 className="font-semibold wrap-anywhere">{data.filename}</h2>
        <Badge variant="outline">{phaseLabels[data.phase]}</Badge>
        <Badge variant="secondary">{data.method === "claude" ? "Claude" : "Local"}</Badge>
      </div>
      {data.instructions ? (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Instructions Claude followed</summary>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">{data.instructions}</pre>
        </details>
      ) : null}
      {data.review.length ? <ul className="grid gap-1 text-xs text-muted-foreground">{data.review.map((line) => <li key={line}>{line}</li>)}</ul> : null}
      {data.phase === "scanning" || data.phase === "extracting" ? <Reading workspaceId={workspaceId} run={data} /> : null}
      {data.phase === "schema_review" ? <CreatePanel workspaceId={workspaceId} run={data} admin={admin} schemaDirty={schemaDirty} /> : null}
      {data.phase === "staging" && data.complete === false ? <Resume workspaceId={workspaceId} run={data} /> : null}
      {data.phase === "staging" && data.complete !== false ? <Done workspaceId={workspaceId} run={data} /> : null}
      <Tabs active={tab} onChange={setTab} counts={read ? { client: (data.client_entries ?? []).length, entities: data.records.length } : {}} />
      <div id={`import-panel-${tab}`} role="tabpanel" aria-labelledby={`import-tab-${tab}`}>
        {tab === "client" ? <ClientTab run={data} /> : null}
        {tab === "schema" ? <SchemaTab workspaceId={workspaceId} run={data} onDirty={setSchemaDirty} /> : null}
        {tab === "entities" ? <EntitiesTab workspaceId={workspaceId} run={data} /> : null}
      </div>
    </div>
  )
}

export function ImportPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: { path: { workspace_id: workspaceId } } })),
  })
  const claude = status.data?.provider === "anthropic"
  const runs = useImports(workspaceId)
  const remove = useDeleteImport(workspaceId)
  const [open, setOpen] = useState<string>()
  if (workspace.isPending || runs.isPending) return <PageSkeleton />
  if (workspace.isError) return <ErrorState error={workspace.error} onRetry={() => void workspace.refetch()} />
  const role = workspace.data.role
  if (role !== "admin" && role !== "editor") return <PermissionDeniedState />
  if (runs.isError) return <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />

  return (
    <Page>
      <PageHeader title="Import" description="Build or extend this workspace from a file, such as an org chart, meeting notes or a who-is-who. Octopus reads it, shows the types, records and links it finds, and creates them when you click Create graph. Anything the file leaves missing becomes a task for you." />
      {open ? (
        <RunView workspaceId={workspaceId} runId={open} admin={role === "admin"} close={() => setOpen(undefined)} />
      ) : (
        <>
          <StartImport workspaceId={workspaceId} claude={claude} onStarted={setOpen} />
          {runs.data.length ? (
            <section className="grid gap-2" aria-labelledby="imports-title">
              <h2 id="imports-title" className="font-semibold">Your imports</h2>
              <ul className="grid gap-2">
                {runs.data.map((run) => (
                  <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium wrap-anywhere">{run.filename}</span>
                      <Badge variant="outline">{phaseLabels[run.phase]}</Badge>
                      <time className="text-xs text-muted-foreground" dateTime={run.created_at}>{new Date(run.created_at).toLocaleString()}</time>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setOpen(run.id)}>Open</Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Delete import ${run.filename}`} disabled={remove.isPending}
                        onClick={() => remove.mutate(run.id)}><Trash2 aria-hidden /></Button>
                    </div>
                  </li>
                ))}
              </ul>
              {remove.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(remove.error)}</p> : null}
            </section>
          ) : null}
        </>
      )}
    </Page>
  )
}

