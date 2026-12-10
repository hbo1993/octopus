import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { Eye, Network, Shapes, Upload, UserPlus } from "lucide-react"
import type { ReactNode } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"

function Step({
  n,
  icon: Icon,
  title,
  children,
  action,
}: {
  n: number
  icon: typeof Network
  title: string
  children: ReactNode
  action: ReactNode
}) {
  return (
    <li className="flex gap-3 rounded-xl border bg-card p-4">
      <span
        aria-hidden
        className="tabular grid size-7 shrink-0 place-items-center rounded-full bg-ink-soft text-xs font-semibold text-ink-text"
      >
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Icon aria-hidden className="size-4 text-muted-foreground" />
          {title}
        </h3>
        <p className="text-sm text-muted-foreground">{children}</p>
        <div className="pt-1">{action}</div>
      </div>
    </li>
  )
}

function Later() {
  return (
    <Badge variant="outline" className="font-normal text-muted-foreground">
      Available in a later release
    </Badge>
  )
}

/** Empty workspace home: teaches the next steps (UI_DESIGN §3a states). */
export function WorkspaceHome({ workspaceId }: { workspaceId: string }) {
  const { data: workspace } = useWorkspace(workspaceId)
  const types = useNodeTypes(workspaceId, { includeArchived: true })
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const seed = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/demo-seed", {
      params: { path: { workspace_id: workspaceId } },
    })),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.all(workspaceId) })
      void navigate({ to: "/w/$workspaceId/graph", params: { workspaceId }, search: { focus: result.focus_node_id, depth: 2 } })
    },
  })
  if (!workspace) return null
  const isAdmin = workspace.role === "admin"
  const empty = types.data?.length === 0 && relationshipTypes.data?.length === 0
  const canSeed = empty && isAdmin && workspace.data_flag === "synthetic"

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8">
      <header className="flex flex-col gap-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-faint">Home</p>
        <h1 className="text-3xl font-bold tracking-tight">{workspace.name}</h1>
        {empty ? <p className="text-sm text-muted-foreground">
          This workspace is empty. Here's how to get it ready for your engagement.
        </p> : null}
      </header>

      {canSeed ? (
        <div className="grid gap-2 rounded-lg border bg-card p-4">
          <h2 className="font-semibold">Explore a synthetic engagement</h2>
          <p className="text-sm text-muted-foreground">Load a sample ontology and graph with people, projects, and a shared use case.</p>
          <Button type="button" className="justify-self-start" disabled={seed.isPending} onClick={() => seed.mutate()}>
            {seed.isPending ? "Loading demo…" : "Load DGE demo"}
          </Button>
          {seed.error ? <p role="alert" className="text-sm text-destructive">
            {isApiError(seed.error) ? seed.error.detail || errorMessage(seed.error) : errorMessage(seed.error)}
          </p> : null}
        </div>
      ) : null}

      <ol className="flex flex-col gap-2" aria-label="Getting started">
        <Step
          n={1}
          icon={UserPlus}
          title="Bring in your team"
          action={
            isAdmin ? (
              <Link
                to="/w/$workspaceId/admin/members"
                params={{ workspaceId }}
                className="text-sm font-medium text-ink-text underline-offset-4 hover:underline"
              >
                Manage members →
              </Link>
            ) : (
              <span className="text-xs text-muted-foreground">Ask a workspace administrator to add people.</span>
            )
          }
        >
          Add colleagues as viewers, editors or admins. Each addition needs a reason and notifies all administrators.
        </Step>
        <Step n={2} icon={Shapes} title="Configure node and relationship types" action={<Later />}>
          Define the entities and relationships that matter for this engagement, or start from a template.
        </Step>
        <Step n={3} icon={Upload} title="Add or import your first entities" action={<Later />}>
          Create entities by hand or import a CSV, then explore them on the graph.
        </Step>
      </ol>

      <aside className="flex items-start gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
        <Eye aria-hidden className="mt-px size-3.5 shrink-0" />
        Everyone in this workspace sees everything in it. Don't enter anything that isn't appropriate for every member.
      </aside>
    </div>
  )
}
