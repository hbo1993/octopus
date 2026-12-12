import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowRight, Building2, Plus } from "lucide-react"

import { isApiError } from "@/api/problem"
import { ROLE_LABEL } from "@/api/types"
import { DataFlagChip } from "@/components/shell/DataFlagChip"
import { EmptyState, ErrorState, RedirectingState, TableSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { useMe } from "@/features/session/api"

import { useWorkspaces } from "./api"
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog"

export function WorkspacesPage({ createOpen }: { createOpen: boolean }) {
  const navigate = useNavigate()
  const me = useMe()
  const workspaces = useWorkspaces()
  const canCreate = me.data?.can_create_workspaces ?? false

  const setCreateOpen = (open: boolean) =>
    void navigate({ to: "/workspaces", search: open ? { create: true } : {}, replace: true })

  const createButton = canCreate ? (
    <Button size="sm" onClick={() => setCreateOpen(true)}>
      <Plus aria-hidden /> Create workspace
    </Button>
  ) : null

  let body
  if (isApiError(workspaces.error, "unauthenticated")) body = <RedirectingState />
  else if (workspaces.error) body = <ErrorState error={workspaces.error} onRetry={() => void workspaces.refetch()} />
  else if (workspaces.isPending) body = <TableSkeleton rows={3} label="Loading workspaces" />
  else if (workspaces.data.length === 0)
    body = (
      <EmptyState icon={Building2} title="No workspaces yet" actions={createButton}>
        {canCreate
          ? "Create a workspace for an engagement. You'll be its first administrator and can invite your team."
          : "You aren't a member of any workspace. Ask a workspace administrator to add you."}
      </EmptyState>
    )
  else
    body = (
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {workspaces.data.map((workspace) => (
          <li key={workspace.id}>
            <Link
              to="/w/$workspaceId/graph"
              params={{ workspaceId: workspace.id }}
              className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2 focus-visible:bg-surface-2"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{workspace.name}</span>
              <DataFlagChip flag={workspace.data_flag} />
              <span className="w-14 text-right text-xs text-muted-foreground">{ROLE_LABEL[workspace.role]}</span>
              <ArrowRight aria-hidden className="size-4 text-fg-faint transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        ))}
      </ul>
    )

  return (
    <div className="flex flex-col">
      <section className="bg-black px-6 py-12 text-white">
        <div className="mx-auto flex w-full max-w-3xl items-end justify-between gap-6">
          <div className="flex flex-col gap-3">
            <span aria-hidden className="brand-logo size-10 text-white" />
            <p className="eyebrow text-white/70">Engagement intelligence</p>
            <h1 className="text-4xl font-bold tracking-tight">Workspaces</h1>
            <p className="text-sm text-white/70">Only workspaces you're a member of are listed.</p>
          </div>
          {workspaces.data && workspaces.data.length > 0 ? createButton : null}
        </div>
      </section>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-10">
        {body}
        {canCreate ? <CreateWorkspaceDialog open={createOpen} onOpenChange={setCreateOpen} /> : null}
      </div>
    </div>
  )
}
