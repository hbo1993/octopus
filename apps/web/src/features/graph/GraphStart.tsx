import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FileUp, Network } from "lucide-react"
import { useEffect } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import { EmptyState, ErrorState, PageSkeleton } from "@/components/states/States"
import { Button } from "@/components/ui/button"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"

import { recentFocus } from "./api"

export function GraphStart({ workspaceId, onStart }: {
  workspaceId: string
  onStart: (id: string, demo?: true) => void
}) {
  const queryClient = useQueryClient()
  const workspace = useWorkspace(workspaceId)
  const nodes = useNodes(workspaceId, { type: null, q: "", includeArchived: false })
  const canSetUp = workspace.data?.role === "admin"
  const types = useNodeTypes(workspaceId, { includeArchived: true, enabled: canSetUp })
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true, enabled: canSetUp })
  const canSeed = canSetUp && types.data?.length === 0 && relationshipTypes.data?.length === 0
  const firstPage = nodes.data?.pages[0]?.items
  const initial = recentFocus.get(workspaceId).find((id) => firstPage?.some((node) => node.id === id)) ?? firstPage?.[0]?.id

  useEffect(() => {
    if (initial) onStart(initial)
  }, [initial, onStart])

  const seed = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/demo-seed", {
      params: { path: { workspace_id: workspaceId } },
    })),
    onSuccess: (result) => {
      onStart(result.focus_node_id, true)
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.all(workspaceId) })
    },
  })

  if (nodes.isPending || initial) return <PageSkeleton />
  if (nodes.isError) return <ErrorState error={nodes.error} onRetry={() => void nodes.refetch()} />

  const role = workspace.data?.role
  const canImport = role === "admin" || role === "editor"
  const fresh = canSeed  // an administrator in a workspace with no schema yet
  const fromDocument = canImport ? (
    <Button variant="default" asChild>
      <Link to="/w/$workspaceId/import" params={{ workspaceId }}>
        <FileUp aria-hidden /> Start from a document
      </Link>
    </Button>
  ) : null
  return (
    <div className="m-auto w-full max-w-md px-4 py-8">
      {fresh ? (
        <EmptyState icon={Network} title="How do you want to start?" actions={
          <div className="flex w-full flex-col items-stretch gap-2 sm:w-auto">
            {fromDocument}
            <Button type="button" variant="outline" disabled={seed.isPending} onClick={() => seed.mutate()}>
              {seed.isPending ? "Loading demo…" : "Load DGE demo"}
            </Button>
            <Button variant="ghost" asChild>
              <Link to="/w/$workspaceId/admin/node-types" params={{ workspaceId }}>Set up node types yourself</Link>
            </Button>
          </div>
        }>
          Octopus AI can read a brief, an account plan or meeting notes and propose the graph and the
          client&apos;s general rules. You review everything before it&apos;s added.
        </EmptyState>
      ) : (
        <EmptyState icon={Network} title="No entities to explore" actions={canImport ? (
          <div className="flex flex-wrap justify-center gap-2">
            {fromDocument}
            <Button variant="outline" asChild>
              <Link to={canSetUp && types.data?.length === 0 ? "/w/$workspaceId/admin/node-types" : "/w/$workspaceId/entities"} params={{ workspaceId }}>
                {canSetUp && types.data?.length === 0 ? "Set up node types" : "Manage entities"}
              </Link>
            </Button>
          </div>
        ) : null}>
          {canImport
            ? "Add entities by hand, or let Octopus AI propose them from a document for you to review."
            : "Entities will appear here once they’re added to the workspace."}
        </EmptyState>
      )}
      {seed.error ? (
        <p role="alert" className="mt-3 text-center text-sm text-destructive">
          {isApiError(seed.error) ? seed.error.detail || errorMessage(seed.error) : errorMessage(seed.error)}
        </p>
      ) : null}
    </div>
  )
}
