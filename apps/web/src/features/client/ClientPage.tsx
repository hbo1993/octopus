import { Link } from "@tanstack/react-router"
import { ArrowDown, ArrowUp, Building2, FileUp, Pencil, Plus, Trash2 } from "lucide-react"
import { useState } from "react"

import { errorMessage } from "@/api/problem"
import { Page, PageHeader } from "@/components/layout/Page"
import { EmptyState, ErrorState, PageSkeleton } from "@/components/states/States"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useWorkspace } from "@/features/workspaces/api"
import { formatDate } from "@/lib/format"

import {
  type ClientEntry,
  clientClaimLabel,
  useAddClientEntry,
  useArchiveClientEntry,
  useClientEntries,
  useUpdateClientEntry,
} from "./api"
import { ClientEntryForm } from "./ClientEntryForm"
import { ClientSidePanel } from "./ClientSidePanel"

function EntryItem({ entry, index, count, workspaceId, canEdit }: {
  entry: ClientEntry
  index: number
  count: number
  workspaceId: string
  canEdit: boolean
}) {
  const [editing, setEditing] = useState(false)
  const update = useUpdateClientEntry(workspaceId)
  const archive = useArchiveClientEntry(workspaceId)
  const move = (position: number) => update.mutate({ entry, body: { position } })
  if (editing) {
    return (
      <li className="rounded-lg border bg-card p-4">
        <ClientEntryForm workspaceId={workspaceId}
          initial={{ title: entry.title, body: entry.body, claim_type: entry.claim_type }}
          pending={update.isPending}
          error={update.error}
          submitLabel="Save entry"
          onCancel={() => setEditing(false)}
          onSubmit={(body) => update.mutate({ entry, body }, { onSuccess: () => setEditing(false) })}
        />
      </li>
    )
  }
  const author = entry.author ? entry.author.display_name : "A former member"
  return (
    <li aria-labelledby={`client-entry-${entry.id}`} className="group flex flex-col gap-2 rounded-lg border bg-card p-4">
      <div className="flex items-start gap-3">
        <h2 id={`client-entry-${entry.id}`} className="text-base font-semibold">{entry.title}</h2>
        {canEdit ? (
          <div className="ml-auto flex shrink-0 gap-0.5 text-muted-foreground">
            <Button type="button" size="icon-sm" variant="ghost" disabled={index === 0 || update.isPending}
              aria-label={`Move ${entry.title} up`} onClick={() => move(index - 1)}>
              <ArrowUp aria-hidden />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" disabled={index === count - 1 || update.isPending}
              aria-label={`Move ${entry.title} down`} onClick={() => move(index + 1)}>
              <ArrowDown aria-hidden />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${entry.title}`} onClick={() => setEditing(true)}>
              <Pencil aria-hidden />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" disabled={archive.isPending}
              aria-label={`Remove ${entry.title}`} onClick={() => archive.mutate(entry)}>
              <Trash2 aria-hidden />
            </Button>
          </div>
        ) : null}
      </div>
      <p className="max-w-prose whitespace-pre-wrap text-sm leading-relaxed">{entry.body}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline">{clientClaimLabel(entry.claim_type)}</Badge>
        <span>
          {author}, {formatDate(entry.created_at)}
          {entry.edited ? ` · edited ${formatDate(entry.updated_at)}` : ""}
        </span>
      </div>
      {update.isError && !editing ? <p role="alert" className="text-xs text-destructive">{errorMessage(update.error)}</p> : null}
      {archive.isError ? <p role="alert" className="text-xs text-destructive">{errorMessage(archive.error)}</p> : null}
    </li>
  )
}

/**
 * Client entries (ADR-0022): workspace-level information about the client, in order. Everyone in
 * the workspace reads them; editors add, edit, move and remove them. Octopilot cites them.
 */
export function ClientPage({ workspaceId }: { workspaceId: string }) {
  const workspace = useWorkspace(workspaceId)
  const entries = useClientEntries(workspaceId)
  const add = useAddClientEntry(workspaceId)
  const [adding, setAdding] = useState(false)
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"

  if (entries.isPending) return <PageSkeleton />
  if (entries.isError) return <ErrorState error={entries.error} onRetry={() => void entries.refetch()} />

  const addButton = canEdit && !adding ? (
    <Button size="sm" onClick={() => setAdding(true)}><Plus aria-hidden /> New entry</Button>
  ) : null
  const form = adding ? (
    <div className="rounded-lg border bg-card p-4">
      <ClientEntryForm workspaceId={workspaceId}
        pending={add.isPending}
        error={add.error}
        submitLabel="Add entry"
        onCancel={() => { setAdding(false); add.reset() }}
        onSubmit={(body) => add.mutate(body, { onSuccess: () => setAdding(false) })}
      />
    </div>
  ) : null

  return (
    <div className="relative flex h-full min-h-0">
    <div className="min-w-0 flex-1 overflow-y-auto">
    <Page width="narrow">
      <PageHeader
        title="Client"
        count={entries.data.length || undefined}
        description="What applies to the whole engagement: overview, rules of engagement, the sponsor's priorities. Octopilot uses these entries as context and can add or update them for you."
        actions={entries.data.length ? addButton : null}
      />
      {form}
      {entries.data.length ? (
        <ol className="flex flex-col gap-3">
          {entries.data.map((entry, index) => (
            <EntryItem key={`${entry.id}:${entry.version}`} entry={entry} index={index} count={entries.data.length}
              workspaceId={workspaceId} canEdit={canEdit} />
          ))}
        </ol>
      ) : !adding ? (
        <EmptyState icon={Building2} title="No client entries yet" actions={canEdit ? (
          <div className="flex flex-wrap justify-center gap-2">
            {addButton}
            <Button size="sm" variant="outline" asChild>
              <Link to="/w/$workspaceId/import" params={{ workspaceId }}><FileUp aria-hidden /> Add from a document</Link>
            </Button>
          </div>
        ) : null}>
          {canEdit
            ? "Add what everyone on the engagement should know, or let Octopilot find it in a document for you to review."
            : "An editor can add what everyone on the engagement should know."}
        </EmptyState>
      ) : null}
    </Page>
    </div>
    <ClientSidePanel workspaceId={workspaceId} />
    </div>
  )
}
