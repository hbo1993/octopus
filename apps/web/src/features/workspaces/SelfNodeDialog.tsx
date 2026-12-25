import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useId, useState } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { Button } from "@/components/ui/button"
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useCreateNode, useNodes } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { useMe } from "@/features/session/api"

import { workspaceKeys } from "./api"

type Workspace = components["schemas"]["WorkspaceOut"]


type NodeType = components["schemas"]["NodeTypeOut"]

/** People types: the ones with power / interest; otherwise anything that is not an event, milestone or association. */
function personTypes(all: NodeType[]): NodeType[] {
  const types = all.filter((t) => !t.archived_at && !t.is_event && !t.is_milestone && !t.is_association)
  const people = types.filter((t) => t.has_power_interest)
  return people.length ? people : types
}

function useLinkSelfNode(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (nodeId: string | null) =>
      unwrap(
        api.PUT("/api/v1/workspaces/{workspace_id}/me/node", {
          params: { path: { workspace_id: workspaceId } },
          body: { node_id: nodeId },
        }),
      ),
    onSuccess: (workspace) => {
      queryClient.setQueryData(workspaceKeys.detail(workspaceId), workspace)
      // The "pick your record" task disappears once you have one.
      void queryClient.invalidateQueries({ queryKey: ["w", workspaceId, "tasks"] })
    },
  })
}

/** Pick (or, editors, create) the person record that is you. Used by the "Pick the person record that is you" task. */
export function SelfNodePicker({ workspace, onLater, laterLabel = "Later" }: { workspace: Workspace; onLater: () => void; laterLabel?: string }) {
  const ids = { search: useId(), name: useId(), type: useId() }
  const me = useMe()
  const nodeTypes = useNodeTypes(workspace.id)
  const [query, setQuery] = useState("")
  // Prefilled with your own name once it has loaded; your edits win.
  const [nameDraft, setName] = useState<string | null>(null)
  const name = nameDraft ?? me.data?.display_name ?? ""
  const link = useLinkSelfNode(workspace.id)
  const create = useCreateNode(workspace.id)
  const canCreate = workspace.role === "admin" || workspace.role === "editor"

  const candidates = personTypes(nodeTypes.data ?? [])
  const candidateIds = new Set(candidates.map((t) => t.id))
  const [typeKey, setTypeKey] = useState<string | null>(null)
  const chosenType = candidates.find((t) => t.key === typeKey) ?? candidates[0]

  const found = useNodes(workspace.id, { type: null, q: query, includeArchived: false, excludeOpportunities: true }, { enabled: query.trim().length > 0 })
  const matches = (found.data?.pages.flatMap((page) => page.items) ?? []).filter((n) => candidateIds.has(n.type.id)).slice(0, 8)
  const duplicate = isApiError(create.error) && create.error.code === "possible_duplicate"

  const createMine = (acknowledge: boolean) => {
    if (!chosenType || !name.trim()) return
    create.mutate(
      {
        node_type_key: chosenType.key,
        display_name: name.trim(),
        groups: [workspace.team_group],
        mode: "active",
        properties: {},
        ...(acknowledge ? { acknowledge_duplicates: true } : {}),
      },
      { onSuccess: (node) => link.mutate(node.id) },
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Who are you in this workspace?</DialogTitle>
        <DialogDescription>
          Pick the record that represents you, so tasks created for you are assigned to you. Everyone in the
          workspace can see who represents whom.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-1.5">
        <Label htmlFor={ids.search}>Find yourself</Label>
        <Input id={ids.search} type="search" value={query} placeholder="Your name" onChange={(e) => setQuery(e.target.value)} />
        {query.trim() ? (
          matches.length ? (
            <ul aria-label="Matching people" className="flex flex-col gap-1">
              {matches.map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-sm">
                  <span>{n.display_name} <span className="text-xs text-muted-foreground">{n.type.label}</span></span>
                  <Button type="button" size="sm" variant="outline" disabled={link.isPending}
                    onClick={() => link.mutate(n.id)} aria-label={`This is me: ${n.display_name}`}>
                    This is me
                  </Button>
                </li>
              ))}
            </ul>
          ) : found.isFetching ? null : (
            <p className="text-xs text-muted-foreground">No one matches. {canCreate ? "Create your own below." : "Ask an editor to add you, then pick yourself here."}</p>
          )
        ) : null}
      </div>

      {canCreate && chosenType ? (
        <fieldset className="grid gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Or create your own</legend>
          <div className="grid gap-1.5">
            <Label htmlFor={ids.name}>Name</Label>
            <Input id={ids.name} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </div>
          {candidates.length > 1 ? (
            <div className="grid gap-1.5">
              <Label htmlFor={ids.type}>Type</Label>
              <select id={ids.type} className="h-9 rounded-md border bg-background px-2 text-sm" value={chosenType.key}
                onChange={(e) => setTypeKey(e.target.value)}>
                {candidates.map((t) => <option key={t.id} value={t.key}>{t.label}</option>)}
              </select>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">Added to the {workspace.team_group} group.</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!name.trim() || create.isPending || link.isPending} onClick={() => createMine(false)}>
              Create and pick me
            </Button>
            {duplicate ? (
              <Button type="button" size="sm" variant="outline" disabled={create.isPending} onClick={() => createMine(true)}>
                Create anyway
              </Button>
            ) : null}
          </div>
        </fieldset>
      ) : null}

      {create.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {duplicate ? "Someone with a similar name exists. Search for them above, or create anyway." : errorMessage(create.error)}
        </p>
      ) : null}
      {link.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(link.error)}</p> : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onLater}>{laterLabel}</Button>
      </DialogFooter>
    </>
  )
}
