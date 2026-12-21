import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown } from "lucide-react"
import { useState } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage } from "@/api/problem"
import { TypeIcon } from "@/components/TypeIcon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useNodes } from "@/features/entities/api"
import { graphKeys } from "@/features/graph/keys"
import { useNodeTypes } from "@/features/ontology/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"

import { opportunityKey } from "./api"
import { OPPORTUNITY_ICON, OPPORTUNITY_KEY } from "./style"
import { MEDPICC, MEDPICC_ORDER, type MedpiccAssignment, type MedpiccTag } from "./medpicc"

const tagPath = "/api/v1/workspaces/{workspace_id}/opportunities/{opportunity_id}/medpicc/{node_id}"

export function OpportunityPicker({ workspaceId, opportunityId, overview, onOverview, onChange, quiet = false }: {
  workspaceId: string
  /** Borderless, as in the graph toolbar. */
  quiet?: boolean
  opportunityId?: string
  overview: boolean
  onOverview: (focus: string) => void
  onChange: (id?: string) => void
}) {
  const types = useNodeTypes(workspaceId)
  const hasType = types.data?.some((type) => type.key === OPPORTUNITY_KEY) === true
  const list = useNodes(workspaceId, { type: OPPORTUNITY_KEY, q: "", includeArchived: false }, { enabled: hasType })
  const opportunities = list.data?.pages.flatMap((page) => page.items) ?? []
  const selected = opportunities.find((node) => node.id === opportunityId)
  const firstOpportunity = opportunities[0]
  const value = opportunityId ?? (overview ? "all" : "none")
  const label = opportunityId ? selected?.display_name ?? "Selected opportunity" :
    overview ? "All opportunities" : "Opportunity view"
  const loading = types.isPending || (hasType && list.isPending)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant={quiet ? "ghost" : "outline"}
          className={quiet ? "h-8 px-2 text-[13px] font-medium text-muted-foreground hover:text-foreground aria-expanded:text-foreground" : "h-8"}
          aria-label={value === "none" ? label : `Opportunity view: ${label}`}>
          <TypeIcon iconKey={OPPORTUNITY_ICON} className="size-3.5 shrink-0" />
          <span className={quiet ? "hidden max-w-36 truncate @min-[66rem]:inline" : "max-w-32 truncate sm:max-w-44"}>{label}</span>
          <ChevronDown aria-hidden className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-max max-w-[min(22rem,calc(100vw-1rem))]">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => {
          if (next === value) return
          if (next === "all") {
            if (firstOpportunity) onOverview(firstOpportunity.id)
          } else {
            onChange(next === "none" ? undefined : next)
          }
        }}>
          <DropdownMenuRadioItem value="none">No opportunity</DropdownMenuRadioItem>
          {overview || firstOpportunity ? (
            <DropdownMenuRadioItem value="all" disabled={!firstOpportunity}>All opportunities</DropdownMenuRadioItem>
          ) : null}
          {opportunities.map((node) => (
            <DropdownMenuRadioItem value={node.id} key={node.id}>
              <span className="min-w-0 break-words">{node.display_name}</span>
            </DropdownMenuRadioItem>
          ))}
          {opportunityId && !selected ? (
            <DropdownMenuRadioItem value={opportunityId}>Selected opportunity</DropdownMenuRadioItem>
          ) : null}
        </DropdownMenuRadioGroup>
        {!firstOpportunity && !list.isError ? (
          <DropdownMenuItem disabled>{loading ? "Loading opportunities…" : "Create an opportunity in Opportunities"}</DropdownMenuItem>
        ) : null}
        {list.hasNextPage || list.isError ? <DropdownMenuSeparator /> : null}
        {list.hasNextPage ? (
          <DropdownMenuItem disabled={list.isFetchingNextPage} onSelect={(event) => {
            event.preventDefault()
            void list.fetchNextPage()
          }}>
            {list.isFetchingNextPage ? "Loading…" : "More opportunities"}
          </DropdownMenuItem>
        ) : null}
        {list.isError ? (
          <DropdownMenuItem onSelect={(event) => {
            event.preventDefault()
            void list.refetch()
          }}>Retry</DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function MedpiccTagsEditor({ workspaceId, opportunityId, nodeId }: {
  workspaceId: string
  opportunityId: string
  nodeId: string
}) {
  const workspace = useWorkspace(workspaceId)
  const queryClient = useQueryClient()
  const canEdit = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const params = { path: { workspace_id: workspaceId, opportunity_id: opportunityId, node_id: nodeId } }
  const key = [...workspaceKeys.all(workspaceId), "medpicc", opportunityId, nodeId] as const
  const query = useQuery({ queryKey: key, queryFn: () => unwrap(api.GET(tagPath, { params })) })
  const assignment = query.data
  const save = useMutation({
    mutationFn: (body: { tags: MedpiccTag[]; expected_version: number }) =>
      unwrap(api.PATCH(tagPath, { params, body })),
    onSuccess: (assignment) => {
      queryClient.setQueryData(key, assignment)
      void queryClient.invalidateQueries({ queryKey: graphKeys.all(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: opportunityKey(workspaceId, opportunityId) })
    },
  })
  return (
    <section className="grid gap-2 border-t pt-3" aria-label="MEDPICC tags">
      <h3 className="text-sm font-semibold">MEDPICC tags</h3>
      {query.isPending ? <p role="status" className="text-xs text-muted-foreground">Loading tags…</p> : null}
      {query.error ? <p role="alert" className="text-xs text-destructive">{errorMessage(query.error)}</p> : null}
      {assignment ? canEdit ? (
        <TagsForm key={`${opportunityId}:${nodeId}:${assignment.version}`} assignment={assignment}
          pending={save.isPending} onSave={(tags) => save.mutate({ tags, expected_version: assignment.version })} />
      ) : (
        <div className="flex flex-wrap gap-1">
          {query.data.tags.length ? query.data.tags.map((tag) => <Badge key={tag} variant="secondary">{MEDPICC[tag]}</Badge>) :
            <span className="text-xs text-muted-foreground">Untagged</span>}
        </div>
      ) : null}
      {save.error ? <div className="grid gap-1 text-xs">
        <p role="alert" className="text-destructive">{errorMessage(save.error)}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => { save.reset(); void query.refetch() }}>Reload tags</Button>
      </div> : null}
    </section>
  )
}

function TagsForm({ assignment, pending, onSave }: {
  assignment: MedpiccAssignment
  pending: boolean
  onSave: (tags: MedpiccTag[]) => void
}) {
  const [tags, setTags] = useState(assignment.tags)
  const changed = tags.length !== assignment.tags.length || tags.some((tag, index) => tag !== assignment.tags[index])
  return (
    <form className="grid gap-2" onSubmit={(event) => {
      event.preventDefault()
      if (changed && !pending) onSave(tags)
    }}>
      <fieldset className="grid gap-1" disabled={pending}>
        <legend className="sr-only">Tags for this opportunity</legend>
        {MEDPICC_ORDER.map((tag) => (
          <label className="flex items-center gap-2 text-xs" key={tag}>
            <input type="checkbox" checked={tags.includes(tag)}
              onChange={(event) => setTags(event.target.checked ? [...tags, tag] : tags.filter((value) => value !== tag))} />
            {MEDPICC[tag]}
          </label>
        ))}
      </fieldset>
      {tags.length > 1 ? (
        <label className="grid gap-1 text-xs">
          Group under
          <select className="rounded border bg-background p-1" disabled={pending} value={tags[0]}
            onChange={(event) => {
              const first = tags.find((tag) => tag === event.target.value)
              if (first) setTags([first, ...tags.filter((tag) => tag !== first)])
            }}>
            {tags.map((tag) => <option value={tag} key={tag}>{MEDPICC[tag]}</option>)}
          </select>
        </label>
      ) : null}
      <Button type="submit" size="sm" className="justify-self-start" disabled={!changed || pending}>Save tags</Button>
    </form>
  )
}
