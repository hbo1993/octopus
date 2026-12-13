import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FileText } from "lucide-react"
import { useState, type ComponentProps, type FormEvent } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { useNodeTypes } from "@/features/ontology/api"
import { NodeTypeDialog } from "@/features/ontology/NodeTypeDialog"
import { RelationshipTypeDialog } from "@/features/ontology/RelationshipTypeDialog"

type Plan = components["schemas"]["KickoffOut"]
type RelationshipSuggestion = NonNullable<ComponentProps<typeof RelationshipTypeDialog>["suggestion"]>

const limit = 60_000
const example = [
  "Entity: Project | Atlas rollout | Deploy the new reporting system",
  "Entity: Person | Riley Chen | Delivery manager",
  "Link: Riley Chen | leads | Atlas rollout",
].join("\n")
const statusLabels = { reuse: "Reuse existing", create: "Ready for review", new_type: "Type to define", review: "Needs clarification" }
const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase()

export function ProjectKickoff({ workspaceId, claude, admin }: { workspaceId: string; claude: boolean; admin: boolean }) {
  const [open, setOpen] = useState(false)
  const [brief, setBrief] = useState("")
  const [fileError, setFileError] = useState("")
  const [sendToClaude, setSendToClaude] = useState(false)
  const [internal, setInternal] = useState(false)
  const [stage, setStage] = useState(false)
  const [nodeSuggestion, setNodeSuggestion] = useState<string>()
  const [relationshipSuggestion, setRelationshipSuggestion] = useState<RelationshipSuggestion>()
  const client = useQueryClient()
  const nodeTypes = useNodeTypes(workspaceId, { enabled: open && admin })
  const mutation = useMutation({
    mutationFn: (body: components["schemas"]["KickoffIn"]) =>
      unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/project-kickoff", {
        params: { path: { workspace_id: workspaceId } }, body,
      })),
    onSuccess: (result) => {
      if (result.draft) void client.invalidateQueries({ queryKey: ["w", workspaceId, "change-sets"] })
    },
  })

  function updateBrief(value: string) {
    setBrief(value)
    setFileError("")
    mutation.reset()
  }

  async function loadBrief(file?: File) {
    if (!file) return
    try {
      if (!/\.(txt|md)$/i.test(file.name) || file.size > limit * 4) {
        setFileError("Choose a text or Markdown file of up to 60,000 characters.")
        return
      }
      const content = await file.text()
      if (content.length > limit) {
        setFileError("This brief exceeds 60,000 characters. Use one section at a time.")
        return
      }
      updateBrief(content)
    } catch {
      setFileError("The file could not be read.")
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!brief.trim() || brief.length > limit || mutation.isPending) return
    const useClaude = claude && sendToClaude && !internal
    const previous = mutation.isError ? mutation.variables : undefined
    const sameRequest = previous?.brief === brief && previous.use_claude === useClaude &&
      previous.internal_only === internal && previous.stage_records === stage
    mutation.mutate({
      brief,
      request_id: sameRequest ? previous.request_id : crypto.randomUUID(),
      use_claude: useClaude,
      internal_only: internal,
      stage_records: stage,
    })
  }

  const plan = mutation.data
  const entityTypes = new Map(plan?.entities.filter((entity) => entity.status !== "review")
    .map((entity) => [normalize(entity.name), entity.entity_type]))
  const proposedTypes = [...new Set(plan?.entities.filter((entity) => entity.status === "new_type").map((entity) => entity.entity_type))]
  const activeTypes = nodeTypes.data ?? []
  const findType = (name?: string) => {
    const matches = activeTypes.filter((type) => name && [type.key, type.label].some((label) => normalize(label) === normalize(name)))
    return matches.length === 1 ? matches[0] : undefined
  }
  const staged = plan?.draft
  const canDefineTypes = admin && !mutation.variables?.internal_only

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className="h-7 justify-start px-1.5">
          <FileText aria-hidden /> Start a project
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto wrap-anywhere sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Start a project</DialogTitle>
          <DialogDescription>
            Build a project plan from a synthetic brief. Review proposed types, entities, and links against their source passages.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <label className="grid gap-1.5 font-medium">
            Project brief
            <Textarea value={brief} rows={7} maxLength={limit} required className="font-normal"
              onChange={(event) => updateBrief(event.target.value)} disabled={mutation.isPending} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs">
              Import text or Markdown
              <input type="file" accept=".txt,.md,text/plain,text/markdown" className="block w-full max-w-64"
                onChange={(event) => {
                  void loadBrief(event.currentTarget.files?.[0])
                  event.currentTarget.value = ""
                }} disabled={mutation.isPending} />
            </label>
            <Button type="button" variant="outline" size="sm" disabled={mutation.isPending} onClick={() => updateBrief(example)}>
              Load sample brief
            </Button>
          </div>
          {fileError ? <p role="alert" className="text-destructive">{fileError}</p> : null}
          <div className="grid gap-2 text-xs">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={internal} disabled={mutation.isPending} onChange={(event) => setInternal(event.target.checked)} />
              Mark this brief Internal Only
            </label>
            {claude ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={sendToClaude && !internal} disabled={internal || mutation.isPending}
                  onChange={(event) => setSendToClaude(event.target.checked)} />
                Send this synthetic brief to Claude to analyze prose
              </label>
            ) : null}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={stage} disabled={mutation.isPending} onChange={(event) => setStage(event.target.checked)} />
              Stage compatible new records in a Change Set
            </label>
          </div>
          {!claude || !sendToClaude || internal ? (
            <p className="text-xs text-muted-foreground">
              Local mode reads formatted Entity and Link lines. Load the sample for the format.
            </p>
          ) : null}
          <Button type="submit" className="justify-self-start" disabled={!brief.trim() || mutation.isPending}>
            {mutation.isPending ? "Analyzing brief…" : "Analyze brief"}
          </Button>
          {mutation.isPending ? <p role="status">Analyzing the document and checking workspace matches…</p> : null}
          {mutation.error ? (
            <p role="alert" className="text-destructive">
              {isApiError(mutation.error) ? mutation.error.detail || errorMessage(mutation.error) : errorMessage(mutation.error)}
            </p>
          ) : null}
        </form>
        {plan ? (
          <section aria-label="Project plan" className="grid gap-4 border-t pt-4">
            <h2 className="text-lg font-semibold">Project plan</h2>
            {plan.sections > 0 ? (
              <p className="text-muted-foreground">
                {plan.entities.length} entities · {plan.links.length} links · {plan.sections} {plan.sections === 1 ? "section" : "sections"} reviewed
              </p>
            ) : null}
            {staged ? (
              <Button asChild size="sm" className="justify-self-start">
                <Link to="/w/$workspaceId/change-sets" params={{ workspaceId }}
                  search={{ proposal: staged.change_set_id }} onClick={() => setOpen(false)}>
                  Review project Change Set
                </Link>
              </Button>
            ) : null}
            {plan.review.length ? (
              <ul aria-label="Review notes" className="list-disc space-y-1 pl-5 text-sm">
                {[...new Set(plan.review)].map((message) => <li key={message}>{message}</li>)}
              </ul>
            ) : null}
            {proposedTypes.length ? (
              <section className="grid gap-2">
                <h3 className="font-semibold">Node types to define</h3>
                {canDefineTypes ? (
                  <div className="flex flex-wrap gap-2">
                    {proposedTypes.map((type) => (
                      <Button key={type} size="sm" variant="outline" type="button" disabled={Boolean(findType(type))}
                        onClick={() => setNodeSuggestion(type)}>
                        {findType(type) ? `${type} added` : `Review ${type} type`}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    {mutation.variables?.internal_only
                      ? "Review these Internal Only type proposals with an administrator."
                      : `An administrator can review and add ${proposedTypes.join(", ")}.`}
                  </p>
                )}
              </section>
            ) : null}
            <PlanRecords plan={plan} />
            {canDefineTypes && plan.links.some((link) => link.status === "new_type") ? (
              <section className="grid gap-2">
                <h3 className="font-semibold">Relationship types to define</h3>
                {plan.links.filter((link) => link.status === "new_type").map((link) => {
                  const source = findType(entityTypes.get(normalize(link.source)))
                  const target = findType(entityTypes.get(normalize(link.target)))
                  return (
                    <Button key={link.evidence.start + link.relationship} variant="outline" type="button"
                      className="h-auto justify-self-start whitespace-normal text-left" disabled={!source || !target}
                      onClick={() => {
                        if (source && target) setRelationshipSuggestion({
                          label: link.relationship, sourceIds: [source.id], targetIds: [target.id],
                        })
                      }}>
                      Review {link.relationship} ({source?.label ?? link.source} → {target?.label ?? link.target})
                    </Button>
                  )
                })}
              </section>
            ) : null}
            {proposedTypes.length || plan.links.some((link) => link.status === "new_type") ? (
              <p className="text-xs text-muted-foreground">
                Review node types before relationship types. Analyze the brief again after saving schema changes to stage the newly compatible records.
              </p>
            ) : null}
          </section>
        ) : null}
      </DialogContent>
      {nodeSuggestion ? (
        <NodeTypeDialog workspaceId={workspaceId} suggestedLabel={nodeSuggestion} open
          onOpenChange={(next) => { if (!next) setNodeSuggestion(undefined) }} />
      ) : null}
      {relationshipSuggestion ? (
        <RelationshipTypeDialog workspaceId={workspaceId} suggestion={relationshipSuggestion} open
          onOpenChange={(next) => { if (!next) setRelationshipSuggestion(undefined) }} />
      ) : null}
    </Dialog>
  )
}

function PlanRecords({ plan }: { plan: Plan }) {
  return (
    <>
      {plan.entities.length ? (
        <section className="grid gap-2">
          <h3 className="font-semibold">Entities</h3>
          <ul className="grid gap-2">
            {plan.entities.map((entity) => (
              <li key={entity.name} className="grid gap-1 rounded-md border p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{entity.name}</strong>
                  <span>{entity.entity_type}</span>
                  <Badge variant="outline">{statusLabels[entity.status]}</Badge>
                </div>
                {entity.description ? <p>{entity.description}</p> : null}
                <blockquote className="border-l pl-2 text-xs text-muted-foreground">{entity.source.quote}</blockquote>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {plan.links.length ? (
        <section className="grid gap-2">
          <h3 className="font-semibold">Relationships</h3>
          <ul className="grid gap-2">
            {plan.links.map((link) => (
              <li key={`${link.source}:${link.relationship}:${link.target}`} className="grid gap-1 rounded-md border p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{link.source} → {link.relationship} → {link.target}</strong>
                  <Badge variant="outline">{statusLabels[link.status]}</Badge>
                </div>
                {link.detail ? <p>{link.detail}</p> : null}
                {link.supporting_source ? (
                  <blockquote className="border-l pl-2 text-xs text-muted-foreground">{link.supporting_source.quote}</blockquote>
                ) : null}
                <blockquote className="border-l pl-2 text-xs text-muted-foreground">{link.evidence.quote}</blockquote>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}
