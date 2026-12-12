import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowLeft, ArrowRight, Network, Plus, Target } from "lucide-react"
import { useState } from "react"

import { isApiError } from "@/api/problem"
import { EmptyState, ErrorState, NotFoundState, PageSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNodes } from "@/features/entities/api"
import { useWorkspace } from "@/features/workspaces/api"

import { useOpportunity } from "./api"
import { noteFields } from "./medpicc"
import { OpportunityForm } from "./OpportunityForm"
import { OPPORTUNITY_COLOR, OPPORTUNITY_KEY } from "./style"

function OpportunityIcon() {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-amber-500/10" style={{ color: OPPORTUNITY_COLOR }}>
      <Target aria-hidden className="size-5" />
    </span>
  )
}

export function OpportunitiesPage({ workspaceId }: { workspaceId: string }) {
  const navigate = useNavigate()
  const workspace = useWorkspace(workspaceId)
  const [showArchived, setShowArchived] = useState(false)
  const [search, setSearch] = useState("")
  const [creating, setCreating] = useState(false)
  const list = useNodes(workspaceId, { type: OPPORTUNITY_KEY, q: search, includeArchived: showArchived })
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const opportunities = list.data?.pages.flatMap((page) => page.items) ?? []
  return (
    <div className="mx-auto grid max-w-5xl gap-5 p-6 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-3 text-2xl font-semibold"><OpportunityIcon />Opportunities</h1>
        {canEdit ? <Button onClick={() => setCreating(true)}><Plus aria-hidden />New opportunity</Button> : null}
      </header>
      <div className="flex flex-wrap items-center gap-3">
        <Input className="max-w-sm" type="search" value={search} maxLength={200} aria-label="Search opportunities"
          placeholder="Search opportunities" onChange={(event) => setSearch(event.target.value)} />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input className="size-4 accent-primary" type="checkbox" checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)} />
          Show archived
        </label>
      </div>
      {list.isPending ? <PageSkeleton /> :
        list.isError && !list.data ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> :
        !opportunities.length ? <EmptyState icon={Target} title={search.trim() ? "No matching opportunities" : "No opportunities yet"} /> :
        <ul aria-label="Opportunities" className="grid gap-3 sm:grid-cols-2">
          {opportunities.map((item) => (
            <li key={item.id} className="min-w-0">
              <Link
                {...(item.lifecycle === "archived"
                  ? { to: "/w/$workspaceId/entities/$nodeId" as const, params: { workspaceId, nodeId: item.id } }
                  : { to: "/w/$workspaceId/opportunities/$opportunityId" as const, params: { workspaceId, opportunityId: item.id } })}
                className="flex h-full items-center gap-3 rounded-xl border bg-card p-3 font-medium hover:border-amber-600/60">
                <OpportunityIcon />
                <span className="min-w-0 flex-1 break-words">{item.display_name}</span>
                {item.lifecycle === "archived" ? <span className="text-xs text-muted-foreground">Archived</span> : null}
                <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>}
      {list.hasNextPage ? <Button variant="outline" className="justify-self-start" disabled={list.isFetchingNextPage}
        onClick={() => void list.fetchNextPage()}>Load more</Button> : null}
      {creating ? <OpportunityForm workspaceId={workspaceId} onClose={() => setCreating(false)} onSaved={(saved) => {
        setCreating(false)
        void navigate({ to: "/w/$workspaceId/opportunities/$opportunityId", params: { workspaceId, opportunityId: saved.id } })
      }} /> : null}
    </div>
  )
}

export function OpportunityPage({ workspaceId, opportunityId }: { workspaceId: string; opportunityId: string }) {
  const record = useOpportunity(workspaceId, opportunityId)
  const workspace = useWorkspace(workspaceId)
  const [editing, setEditing] = useState(false)
  if (record.isPending) return <PageSkeleton />
  if (isApiError(record.error, "not_found")) return <NotFoundState />
  if (!record.data) return <ErrorState error={record.error} onRetry={() => void record.refetch()} />
  const opportunity = record.data
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"

  return (
    <div className="mx-auto grid max-w-5xl gap-5 p-6 sm:p-8">
      <Link to="/w/$workspaceId/opportunities" params={{ workspaceId }}
        className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="size-4" />Opportunities
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex min-w-0 items-center gap-3 text-2xl font-semibold">
          <OpportunityIcon /><span className="break-words">{opportunity.display_name}</span>
        </h1>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link to="/w/$workspaceId/graph" params={{ workspaceId }}
            search={{ focus: opportunityId, opportunity: opportunityId }}>
            <Network aria-hidden />View on graph
          </Link></Button>
          <Button asChild variant="ghost">
            <Link to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: opportunityId }}>Entity record</Link>
          </Button>
          {canEdit ? <Button onClick={() => setEditing(true)}>Edit opportunity</Button> : null}
        </div>
      </header>
      <dl className="grid gap-3 sm:grid-cols-2">
        {([["champion", "Champions"], ["economic_buyer", "Economic buyers"]] as const).map(([field, label]) => (
          <div key={field} className="grid content-start gap-2 rounded-xl border bg-card p-4">
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="flex flex-wrap gap-2 text-sm">
              {opportunity[field].length ? opportunity[field].map((person) => (
                <Link key={person.id} to="/w/$workspaceId/entities/$nodeId" params={{ workspaceId, nodeId: person.id }}
                  className="rounded-md bg-muted px-2 py-1 hover:underline">{person.display_name}</Link>
              )) : <span className="text-muted-foreground">None assigned</span>}
            </dd>
          </div>
        ))}
        {noteFields.map(([field, label]) => (
          <div key={field} className={`grid content-start gap-2 rounded-xl border bg-card p-4 ${field === "description" ? "sm:col-span-2" : ""}`}>
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{opportunity.notes[field] || "—"}</dd>
          </div>
        ))}
      </dl>
      {editing ? <OpportunityForm workspaceId={workspaceId} opportunity={opportunity}
        onClose={() => { setEditing(false); void record.refetch() }} onSaved={() => setEditing(false)} /> : null}
    </div>
  )
}
