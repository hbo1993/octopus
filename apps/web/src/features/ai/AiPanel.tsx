import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowUpRight, Network, PanelRightClose, Send } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { CLAIM_TYPE_LABEL, VERIFICATION_LABEL } from "@/features/claims/labels"
import { useNodesById } from "@/features/entities/api"
import { pathParam } from "@/features/graph/viewState"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"
import { cn } from "@/lib/utils"

type Answer = components["schemas"]["AskOut"]
type Citation = components["schemas"]["Citation"]
type Advice = NonNullable<Answer["advice"]>

const providerLabel = { fake: "Local fake provider", anthropic: "Claude", disabled: "AI disabled" }

type ChatRequest = components["schemas"]["ChatIn"]
type ChatResult = components["schemas"]["ChatOut"]

const examples = [
  "Who leads Education Ontology?",
  "What should we do next for Education Ontology?",
  "Create a Person named Delivery Lead",
  "Demo PM is now the Delivery Coordinator. Demo FDE B contributes to Education Ontology.",
]

function requestError(error: unknown) {
  return isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)
}

function SourceLink({ workspaceId, citation }: { workspaceId: string; citation: Citation }) {
  return (
    <Link
      to="/w/$workspaceId/graph"
      params={{ workspaceId }}
      search={{
        focus: citation.focus_node_id,
        citation: citation.kind === "relationship" ? citation.id : undefined,
      }}
      className="inline-flex max-w-full items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent"
    >
      <span className="break-words">{citation.label}</span>
      <ArrowUpRight aria-hidden className="size-3 shrink-0" />
    </Link>
  )
}

function Sources({ workspaceId, citations }: { workspaceId: string; citations: Citation[] }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Sources">
      {citations.map((citation) => (
        <li key={citation.id} className="flex max-w-full flex-wrap items-center gap-2">
          <SourceLink workspaceId={workspaceId} citation={citation} />
          <span className="text-xs text-muted-foreground">
            {CLAIM_TYPE_LABEL[citation.claim_type]} · {VERIFICATION_LABEL[citation.verification]}
          </span>
        </li>
      ))}
    </ul>
  )
}

function AdviceDetails({ workspaceId, advice }: { workspaceId: string; advice: Advice }) {
  return (
    <>
      <div className="grid gap-3">
        <h3 className="text-sm font-semibold">Recommended next steps</h3>
        <ol className="grid list-decimal gap-3 pl-5">
          {advice.actions.map((action) => (
            <li key={action.action} className="space-y-2 break-words border-t pt-3 text-sm">
              <p className="font-medium">{action.action}</p>
              <p>{action.rationale}</p>
              {action.preconditions.length > 0 ? (
                <div className="space-y-1 text-muted-foreground">
                  <p>Preconditions</p>
                  <ul className="list-disc space-y-1 pl-4">
                    {action.preconditions.map((precondition) => <li key={precondition}>{precondition}</li>)}
                  </ul>
                </div>
              ) : null}
              {action.citations.length > 0 ? <Sources workspaceId={workspaceId} citations={action.citations} /> : null}
            </li>
          ))}
        </ol>
      </div>
      {advice.unknowns.length > 0 ? (
        <div className="grid gap-2">
          <h3 className="text-sm font-semibold">Unknowns</h3>
          <dl className="grid gap-2 text-sm">
            {advice.unknowns.map((unknown) => (
              <div key={unknown.question} className="break-words">
                <dt>{unknown.question}</dt>
                <dd className="text-muted-foreground">{unknown.resolution}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      <div className="grid gap-3 text-sm">
        {advice.assumptions.length > 0 ? (
          <div className="grid gap-2">
            <h3 className="font-semibold">Assumptions</h3>
            <ul className="list-disc space-y-1 break-words pl-5">
              {advice.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}
            </ul>
          </div>
        ) : null}
        {advice.alternatives.length > 0 ? (
          <div className="grid gap-2">
            <h3 className="font-semibold">Alternatives</h3>
            <dl className="grid gap-2">
              {advice.alternatives.map((alternative) => (
                <div key={alternative.option} className="break-words">
                  <dt>{alternative.option}</dt>
                  <dd className="text-muted-foreground">{alternative.tradeoff}</dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        {advice.would_change_if.length > 0 ? (
          <div className="grid gap-2">
            <h3 className="font-semibold">What would change this advice</h3>
            <ul className="list-disc space-y-1 break-words pl-5">
              {advice.would_change_if.map((condition) => <li key={condition}>{condition}</li>)}
            </ul>
          </div>
        ) : null}
      </div>
    </>
  )
}

function AnswerCard({ workspaceId, answer, configuredProvider }: {
  workspaceId: string; answer: Answer; configuredProvider: keyof typeof providerLabel
}) {
  const headings = { unknown: "Unknown", decline: "Outside this preview", answer: "Graph answer", advice: "Graph advice" }

  return (
    <section aria-label="Graph answer" className="grid gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{headings[answer.kind]}</h2>
        {answer.distribution === "internal_only" ? <Badge variant="outline">Internal only</Badge> : null}
        {answer.provider !== configuredProvider ? <Badge variant="outline">{providerLabel[answer.provider]}</Badge> : null}
      </div>
      {answer.scope.focus_name ? <p className="break-words text-xs text-muted-foreground">Asked about {answer.scope.focus_name}</p> : null}
      <p className="break-words text-sm">{answer.summary}</p>
      {answer.advice ? <AdviceDetails workspaceId={workspaceId} advice={answer.advice} /> : null}
      {answer.findings.length > 0 ? (
        <ul className="grid gap-3">
          {answer.findings.map((finding) => (
            <li key={finding.citations[0]?.id ?? finding.statement} className="grid gap-2 border-t pt-3">
              <p className="break-words text-sm font-medium">{finding.statement}</p>
              <Sources workspaceId={workspaceId} citations={finding.citations} />
            </li>
          ))}
        </ul>
      ) : null}
      {answer.truncated ? <p className="text-xs text-muted-foreground">The search reached its limit. The graph may contain more matches.</p> : null}
      {answer.connection ? (
        <Button variant="outline" size="sm" asChild className="justify-self-start">
          <Link to="/w/$workspaceId/graph" params={{ workspaceId }}
            search={{ focus: answer.connection.from_id, path: pathParam(answer.connection.from_id, answer.connection.to_id), asOf: answer.connection.as_of }}>
            <Network aria-hidden /> Show connection on graph
          </Link>
        </Button>
      ) : null}
    </section>
  )
}

function DraftCard({ workspaceId, draft }: { workspaceId: string; draft: components["schemas"]["ProposalReceipt"] }) {
  return (
    <section aria-label="Draft result" className="grid gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Change Set ready for review</h3>
        {draft.distribution === "internal_only" ? <Badge variant="outline">Internal only</Badge> : null}
      </div>
      <p className="text-sm">Review the draft and approve the changes you want to apply to the graph.</p>
      {draft.ignored_lines > 0 ? (
        <p className="text-sm text-muted-foreground">
          {draft.ignored_lines} {draft.ignored_lines === 1 ? "line was" : "lines were"} skipped. Check the original notes for anything else you want to capture.
        </p>
      ) : null}
      <Button asChild size="sm" className="justify-self-start">
        <Link to="/w/$workspaceId/change-sets" params={{ workspaceId }}
          search={{ proposal: draft.change_set_id }}>Review Change Set</Link>
      </Button>
    </section>
  )
}

export function AiPanel({ workspaceId, selection, open, onClose }: {
  workspaceId: string
  selection?: string
  open: boolean
  onClose: () => void
}) {
  const workspace = useWorkspace(workspaceId)
  const queryClient = useQueryClient()
  const [clearedFor, setClearedFor] = useState<string>()
  const focus = clearedFor === selection ? undefined : selection
  const ids = focus ? [focus] : []
  const focusNode = useNodesById(workspaceId, ids, { enabled: ids.length > 0 })
  const [turns, setTurns] = useState<{ id: string; message: string; result: ChatResult }[]>([])
  const [input, setInput] = useState("")
  const [internalOnly, setInternalOnly] = useState(false)
  const scope = { path: { workspace_id: workspaceId } }
  const synthetic = workspace.data?.data_flag === "synthetic"
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
    enabled: synthetic,
  })
  const chat = useMutation({
    mutationFn: (body: ChatRequest) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/chat", { params: scope, body })),
    onSuccess: (result, body) => {
      setTurns((previous) => [...previous, { id: body.request_id, message: body.request, result }])
      setInput("")
      if (result.kind === "draft") {
        void queryClient.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "change-sets"] })
      }
    },
    gcTime: 0,
  })

  const messages = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || turns.length === 0) return
    const viewport = messages.current
    const latest = viewport?.querySelector("[role=log]")?.lastElementChild
    if (viewport && latest) {
      viewport.scrollTo?.({ top: viewport.scrollTop + latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top })
    }
  }, [open, turns])

  const focusName = focusNode.data?.[0]?.display_name
  const canDraft = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const pending = chat.isPending
  const provider = status.data?.provider
  const available = synthetic && !status.isError && provider !== undefined && provider !== "disabled"
  const value = input.trim()
  const canSubmit = available && Boolean(value) && !pending
  const suggestions = canDraft ? examples : examples.slice(0, 2)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    const previous = chat.variables
    const retryId = chat.isError && previous?.request === value &&
      previous.internal_only === internalOnly && previous.focus_node_id === focus
      ? previous.request_id : undefined
    chat.mutate({
      request: value,
      request_id: retryId ?? crypto.randomUUID(),
      internal_only: internalOnly,
      focus_node_id: focus,
    })
  }

  return (
    <aside id="octopus-ai" aria-labelledby="octopus-ai-title" hidden={!open}
      className={cn("absolute inset-y-0 right-0 z-20 min-h-0 w-full max-w-96 shrink-0 flex-col border-l bg-card shadow-lg lg:static lg:w-[22rem] lg:shadow-none",
        open ? "flex" : "hidden")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation()
          onClose()
        }
      }}>
      <header className="grid shrink-0 gap-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h2 id="octopus-ai-title" tabIndex={-1} className="mr-auto text-base font-semibold">Octopus AI</h2>
          {provider && provider !== "disabled" ? <Badge variant="outline">{providerLabel[provider]}</Badge> : null}
          <Button size="icon-sm" variant="ghost" aria-label="Close Octopus AI" onClick={onClose}>
            <PanelRightClose aria-hidden />
          </Button>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-xs" aria-label="Question scope">
          <Badge variant="secondary" className="min-w-0 max-w-full">
            <span className="truncate">{focus ? focusName ?? "Selected entity" : "Whole workspace"}</span>
          </Badge>
          {selection ? (
            <button type="button" className="shrink-0 rounded underline underline-offset-2" disabled={pending}
              onClick={() => setClearedFor(focus ? selection : undefined)}>
              {focus ? "Clear selection" : "Use graph selection"}
            </button>
          ) : null}
        </div>
      </header>

      <div ref={messages} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {synthetic && status.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">Loading Octopus AI…</p>
        ) : null}
        {synthetic && status.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">{requestError(status.error)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void status.refetch()}>Retry</Button>
          </div>
        ) : null}
        {synthetic && provider === "disabled" ? (
          <p role="status" className="text-sm text-muted-foreground">Octopus AI is disabled for this deployment.</p>
        ) : null}
        {available && turns.length > 0 ? (
          <div role="log" aria-label="Octopus AI conversation" className="grid gap-4">
            {turns.map(({ id, message, result }) => (
              <div key={id} className="grid gap-2">
                <p className="max-w-[90%] justify-self-end whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm">{message}</p>
                {result.kind === "answer" ? (
                  <AnswerCard workspaceId={workspaceId} answer={result.answer} configuredProvider={provider} />
                ) : result.kind === "draft" ? (
                  <DraftCard workspaceId={workspaceId} draft={result.draft} />
                ) : (
                  <p className="rounded-lg border bg-background p-3 text-sm">{result.message}</p>
                )}
              </div>
            ))}
          </div>
        ) : null}
        {available && turns.length === 0 ? (
          <div className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              {canDraft ? "Ask about the graph, describe a change, or paste meeting notes." : "Ask about the graph."}
            </p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((example) => (
                <Button key={example} type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal text-left"
                  disabled={pending} onClick={() => setInput(example)}>{example}</Button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {available ? (
        <form onSubmit={submit} className="grid shrink-0 gap-2 border-t bg-card p-3">
          <label className="grid gap-1.5 text-sm font-medium">
            Message
            <Textarea value={input} onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
              rows={3} maxLength={8000} required disabled={pending}
              className="max-h-[30svh] resize-y overflow-y-auto font-normal" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={internalOnly} onChange={(event) => setInternalOnly(event.target.checked)} disabled={pending} />
              Mark message Internal only
            </label>
            <Button type="submit" size="sm" disabled={!canSubmit}>
              <Send aria-hidden /> Send
            </Button>
          </div>
          {focusNode.error ? <p role="alert" className="text-sm text-destructive">The selected entity is unavailable.</p> : null}
          {pending ? <p role="status" className="text-sm text-muted-foreground">Working…</p> : null}
          {chat.error ? <p role="alert" className="text-sm text-destructive">{requestError(chat.error)}</p> : null}
        </form>
      ) : null}
    </aside>
  )
}
