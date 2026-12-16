import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FileUp, Layers, Pause, Play, Trash2 } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import { ErrorState, PageSkeleton, PermissionDeniedState } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Page, PageHeader } from "@/components/layout/Page"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"

import {
  IMPORT_FORMATS,
  MAX_IMPORT_BYTES,
  datatypes,
  useAdvanceImport,
  useAnswerQuestions,
  useApplySchema,
  useDeleteImport,
  useImport,
  useImports,
  useSaveProposal,
  useStageBatch,
  useStartImport,
  normalizeProposal,
  type ImportRun,
  type Proposal,
  type ProposalProperty,
} from "./api"

const phaseLabels = {
  scanning: "Reading the file",
  schema_review: "Schema review",
  extracting: "Extracting records",
  staging: "Staging records",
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
  const [useClaude, setUseClaude] = useState(claude)
  const tooLarge = file !== undefined && file.size > MAX_IMPORT_BYTES

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!file || tooLarge || start.isPending) return
    start.mutate({ file, useClaude }, { onSuccess: (run) => onStarted(run.id) })
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg border bg-card p-4">
      <div className="grid gap-1">
        <h2 className="font-semibold">Import a file</h2>
        <p className="text-sm text-muted-foreground">
          Octopus proposes node types, properties, relationship types and groups from the file. An administrator reviews and
          applies the schema, then the records and the client&apos;s general information (such as rules of engagement) are
          staged in batches for review.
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
      {start.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(start.error)}</p> : null}
      <div>
        <Button type="submit" disabled={!file || tooLarge || start.isPending}>
          <FileUp aria-hidden /> {start.isPending ? "Reading file…" : "Analyze file"}
        </Button>
      </div>
    </form>
  )
}

function Reading({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  const advance = useAdvanceImport(workspaceId)
  const [paused, setPaused] = useState(false)
  const running = !paused && !advance.isPending && !advance.isError
  useEffect(() => {
    if (running) advance.mutate(run)
    // Each response replaces the run, so this runs once per section.
  }, [run.version, running]) // eslint-disable-line react-hooks/exhaustive-deps

  const done = Math.min(run.cursor, run.sections)
  return (
    <section className="grid gap-3 rounded-lg border bg-card p-4" aria-labelledby="reading-title">
      <h2 id="reading-title" className="font-semibold">{phaseLabels[run.phase]}</h2>
      <p role="status" className="text-sm">Section {Math.min(done + 1, run.sections)} of {run.sections}</p>
      <progress className="w-full" max={run.sections} value={done} aria-label="Sections read" />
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

function SchemaReview({ workspaceId, run, admin }: { workspaceId: string; run: ImportRun; admin: boolean }) {
  const save = useSaveProposal(workspaceId)
  const apply = useApplySchema(workspaceId)
  // Local edits until they are saved; otherwise the server's current proposal.
  const [edits, setEdits] = useState<Proposal | null>(null)
  const saved = useMemo(() => normalizeProposal(run.proposal), [run.proposal])
  const draft = edits ?? saved
  const dirty = edits !== null
  const typeLabels = useMemo(() => Object.fromEntries(draft.node_types.map((n) => [n.ref, n.label])), [draft])
  const busy = save.isPending || apply.isPending

  function change(mutate: (proposal: Proposal) => void) {
    const next = structuredClone(draft)
    mutate(next)
    setEdits(next)
  }

  function saveDraft(then?: (saved: ImportRun) => void) {
    save.mutate({ run, proposal: draft }, {
      onSuccess: (result) => { setEdits(null); then?.(result) },
    })
  }

  const needsAdmin = run.schema_changes > 0 && !admin
  const applyLabel = run.schema_changes ? `Apply ${run.schema_changes} schema changes` : "Continue with the current schema"

  return (
    <section className="grid gap-4" aria-labelledby="schema-title">
      <div className="grid gap-1">
        <h2 id="schema-title" className="text-lg font-semibold">Review the proposed schema</h2>
        <p className="text-sm text-muted-foreground">
          Select what to create and rename anything that reads oddly. Existing types are reused and keep their settings.
          Every proposal shows a passage from the file.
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
                <label className="flex items-center gap-1 text-xs" title="For people who take part in the work, not for projects, organizations or other things">
                  <input type="checkbox" checked={node.has_power_interest ?? false} disabled={busy}
                    onChange={(event) => change((p) => { p.node_types[nodeIndex].has_power_interest = event.target.checked })} />
                  Power / interest
                </label>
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

      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background py-3">
        <Button variant="outline" disabled={!dirty || busy} onClick={() => saveDraft()}>Save changes</Button>
        <Button disabled={busy || needsAdmin}
          onClick={() => (dirty ? saveDraft((saved) => apply.mutate(saved)) : apply.mutate(run))}>
          {apply.isPending ? "Applying…" : applyLabel}
        </Button>
        {needsAdmin ? <p className="text-sm text-muted-foreground">An administrator must apply new types.</p> : null}
        {save.isError || apply.isError ? (
          <p role="alert" className="text-sm text-destructive">{errorMessage(save.error ?? apply.error)}</p>
        ) : null}
      </div>
    </section>
  )
}

const statusLabels = { existing: "Already in the graph", new: "New", waiting: "Needs an answer", not_in_schema: "Type not selected" } as const

function Staging({ workspaceId, run }: { workspaceId: string; run: ImportRun }) {
  const stage = useStageBatch(workspaceId)
  const answer = useAnswerQuestions(workspaceId)
  const progress = run.progress
  const stats = progress ? [
    ["Records", progress.records],
    ["Already in the graph", progress.existing],
    ["To create", progress.to_create],
    ["Need an answer", progress.waiting_for_answers],
    ["Values to fill", progress.values_to_fill],
    ["Links ready", progress.links_ready],
    ["Links waiting for records", progress.links_waiting],
    ["Links in the graph", progress.links_existing],
    ["Links with unclear names", progress.links_unresolved],
    ["Values that did not fit", progress.values_not_converted],
    ["Declined in review", progress.skipped],
  ] as const : []

  return (
    <section className="grid gap-4" aria-labelledby="staging-title">
      <div className="grid gap-1">
        <h2 id="staging-title" className="text-lg font-semibold">Stage the records</h2>
        <p className="text-sm text-muted-foreground">
          Each batch holds up to 20 changes and opens in Change sets for review. Records are created first, then
          opportunities, missing values and links. Existing values are never overwritten.
        </p>
      </div>
      {stats.length ? (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map(([label, value]) => (
            <div key={label} className="rounded-lg border bg-card p-2">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {run.questions.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Are these the same?</h3>
          <ul className="grid gap-2">
            {run.questions.map((question) => (
              <li key={question.id} className="grid gap-1 rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{question.name}</span>
                  <span className="text-muted-foreground">and</span>
                  <span className="font-medium">{question.other_name}</span>
                  <Badge variant="outline">{question.type_label}</Badge>
                  {question.existing_node_id ? <Badge variant="secondary">In the graph</Badge> : null}
                </div>
                <Quote text={question.quote} />
                <div className="flex gap-2">
                  {(["same", "different"] as const).map((decision) => (
                    <Button key={decision} size="sm" variant="outline" disabled={answer.isPending}
                      onClick={() => answer.mutate({ run, decisions: { [question.id]: decision } })}>
                      {decision === "same" ? "Same" : "Different"}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
          {answer.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(answer.error)}</p> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={stage.isPending} onClick={() => stage.mutate(run)}>
          <Layers aria-hidden /> {stage.isPending ? "Staging…" : "Stage next batch"}
        </Button>
        {stage.data ? (
          <p role="status" className="text-sm">
            {stage.data.message}{" "}
            {stage.data.change_set_id ? (
              <Link className="underline underline-offset-2" to="/w/$workspaceId/change-sets" params={{ workspaceId }}
                search={{ proposal: stage.data.change_set_id }}>Review the batch</Link>
            ) : null}
          </p>
        ) : null}
        {stage.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(stage.error)}</p> : null}
      </div>

      {run.batches.length ? (
        <div className="grid gap-2">
          <h3 className="font-semibold">Batches</h3>
          <ul className="grid gap-1 text-sm">
            {run.batches.map((batch) => (
              <li key={batch.change_set_id} className="flex flex-wrap items-center gap-2">
                <Link className="underline underline-offset-2" to="/w/$workspaceId/change-sets" params={{ workspaceId }}
                  search={{ proposal: batch.change_set_id }}>{batch.title}</Link>
                <Badge variant={batch.status === "applied" ? "secondary" : "outline"}>{batch.status}</Badge>
                <span className="text-xs text-muted-foreground">{batch.items} changes</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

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
    </section>
  )
}

function RunView({ workspaceId, runId, admin, close }: { workspaceId: string; runId: string; admin: boolean; close: () => void }) {
  const run = useImport(workspaceId, runId)
  if (run.isPending) return <PageSkeleton />
  if (run.isError) return <ErrorState error={run.error} onRetry={() => void run.refetch()} />
  const data = run.data
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={close}>All imports</Button>
        <h2 className="font-semibold wrap-anywhere">{data.filename}</h2>
        <Badge variant="outline">{phaseLabels[data.phase]}</Badge>
        <Badge variant="secondary">{data.method === "claude" ? "Claude" : "Local"}</Badge>
      </div>
      {data.review.length ? <ul className="grid gap-1 text-xs text-muted-foreground">{data.review.map((line) => <li key={line}>{line}</li>)}</ul> : null}
      {data.phase === "scanning" || data.phase === "extracting" ? <Reading workspaceId={workspaceId} run={data} /> : null}
      {data.phase === "schema_review" ? <SchemaReview key={data.id} workspaceId={workspaceId} run={data} admin={admin} /> : null}
      {data.phase === "staging" ? <Staging workspaceId={workspaceId} run={data} /> : null}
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
      <PageHeader title="Import" description="Build or extend this workspace from a file." />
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
