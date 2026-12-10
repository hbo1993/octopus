import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { getRouteApi, Link } from "@tanstack/react-router"
import { ArrowUpRight, Network, Send } from "lucide-react"
import { useState, type FormEvent } from "react"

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

const route = getRouteApi("/w/$workspaceId/ai")
type Answer = components["schemas"]["AskOut"]
type Citation = components["schemas"]["Citation"]
type Advice = NonNullable<Answer["advice"]>

const providerLabel = { fake: "Local fake provider", anthropic: "Claude", disabled: "AI disabled" }

const modes = {
  answer: {
    label: "Answer", field: "Your question", submit: "Ask the graph",
    instruction: "Ask about an entity, a recorded relationship, or how two entities are connected.",
    pending: "Searching the graph and checking citations…",
  },
  propose: {
    label: "Propose a change", field: "Describe a change", submit: "Draft a proposal",
    instruction: "Describe a create, rename, or connect action in one sentence. You’ll review the draft in Change Sets.",
    pending: "Preparing a Change Set…",
  },
  capture: {
    label: "Capture notes", field: "Meeting notes", submit: "Draft from notes",
    instruction: "Paste synthetic meeting notes. Start each action line with “Decision:” to include it in the draft.",
    pending: "Finding decisions to review…",
  },
} as const
type Mode = keyof typeof modes

const answerExamples = [
  "Who leads Education Ontology?",
  "How are Demo FDE A and Service Operations connected?",
  "What should we do next for Education Ontology?",
]
const proposalExamples = [
  "Create a Person named Delivery Lead",
  "Rename Demo PM to Programme Lead",
  "Connect Demo PM to Service Operations with Leads",
]
const captureExamples = [
  "Decision: Create a Person named Delivery Lead",
  "Decision: Rename Demo PM to Programme Lead",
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

function AnswerCard({ workspaceId, answer, question, configuredProvider }: {
  workspaceId: string; answer: Answer; question: string; configuredProvider: keyof typeof providerLabel
}) {
  const headings = { unknown: "Unknown", decline: "Outside this preview", answer: "Graph answer", advice: "Graph advice" }

  return (
    <section aria-label="Graph answer" className="grid gap-4 rounded-xl border bg-card p-5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{headings[answer.kind]}</h2>
        {answer.distribution === "internal_only" ? <Badge variant="outline">Internal only</Badge> : null}
        {answer.provider !== configuredProvider ? <Badge variant="outline">{providerLabel[answer.provider]}</Badge> : null}
      </div>
      <p className="break-words text-sm text-muted-foreground">{question}</p>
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

function AskPanel({ workspaceId, focus }: { workspaceId: string; focus?: string }) {
  const workspace = useWorkspace(workspaceId)
  const queryClient = useQueryClient()
  const ids = focus ? [focus] : []
  const focusNode = useNodesById(workspaceId, ids, { enabled: ids.length > 0 })
  const [selectedMode, setMode] = useState<Mode>("answer")
  const [input, setInput] = useState("")
  const [internalOnly, setInternalOnly] = useState(false)
  const scope = { path: { workspace_id: workspaceId } }
  const synthetic = workspace.data?.data_flag === "synthetic"
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
    enabled: synthetic,
  })
  const ask = useMutation({
    mutationFn: ({ question, classification }: { question: string; classification: boolean }) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/ask", {
      params: scope,
      body: { question, focus_node_id: focus, internal_only: classification },
    })),
    gcTime: 0,
  })
  const draft = useMutation({
    mutationFn: ({ action, body }: {
      action: "propose" | "capture"
      body: { request: string; request_id: string; internal_only: boolean }
    }) => action === "capture"
      ? unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/capture", { params: scope, body }))
      : unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/propose", { params: scope, body })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "change-sets"] })
    },
    gcTime: 0,
  })

  const focusName = focusNode.data?.[0]?.display_name
  const canDraft = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const mode = canDraft ? selectedMode : "answer"
  const settings = modes[mode]
  const pending = ask.isPending || draft.isPending
  const provider = status.data?.provider
  const available = synthetic && !status.isError && provider !== undefined && provider !== "disabled"
  const error = mode === "answer" ? ask.error : draft.error
  const value = input.trim()
  const previous = draft.variables
  const retryId = previous?.action === mode &&
    previous.body.request === value && previous.body.internal_only === internalOnly
    ? previous.body.request_id : undefined
  const canSubmit = available && Boolean(value) && !pending &&
    (mode === "answer" ? !focus || Boolean(focusName) : canDraft && !(retryId && draft.isSuccess))
  const suggestions = mode === "propose" ? proposalExamples : mode === "capture" ? captureExamples
    : focus ? ["What do we know about this entity?", "What should we do next for this entity?"] : answerExamples

  function changeMode(next: Mode) {
    if (next === mode || pending) return
    setMode(next)
    setInput("")
    ask.reset()
    draft.reset()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    if (mode === "answer") {
      ask.mutate({ question: value, classification: internalOnly })
      return
    }
    draft.mutate({
      action: mode,
      body: {
        request: value,
        request_id: retryId ?? crypto.randomUUID(),
        internal_only: internalOnly,
      },
    })
  }

  return (
    <div className="mx-auto grid max-w-3xl gap-5 px-5 py-7 sm:px-8">
      <header className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">Octopus AI</h1>
          {provider && provider !== "disabled" && mode === "answer" ? <Badge variant="outline">{providerLabel[provider]}</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Question scope">
          <Badge variant="secondary">{workspace.data?.name ?? "Workspace"}</Badge>
          {focus && mode === "answer" ? <Badge variant="secondary">{focusName ?? "Selected entity"}</Badge> : null}
          {focus && mode === "answer" ? <Link to="/w/$workspaceId/ai" params={{ workspaceId }} search={{}} className="text-xs underline">Clear selection</Link> : null}
        </div>
      </header>

      {workspace.data?.data_flag === "real" ? (
        <p role="status" className="rounded-lg border p-4 text-sm">This preview is available in synthetic workspaces.</p>
      ) : null}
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
        <p role="status" className="rounded-lg border p-4 text-sm">Octopus AI is disabled for this deployment.</p>
      ) : null}
      {available && canDraft ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="AI mode">
          {(["answer", "propose", "capture"] as const).map((option) => (
            <Button key={option} type="button" variant={mode === option ? "default" : "outline"} size="sm"
              aria-pressed={mode === option} disabled={pending} onClick={() => changeMode(option)}>
              {modes[option].label}
            </Button>
          ))}
        </div>
      ) : null}
      {available && (mode === "answer" || canDraft) ? (
        <form onSubmit={submit} className="grid gap-3 rounded-xl border bg-card p-5">
          <p className="text-sm text-muted-foreground">{settings.instruction}</p>
          <label className="grid gap-2 text-sm font-medium">
            {settings.field}
            <Textarea value={input} onChange={(event) => setInput(event.target.value)}
              rows={mode === "capture" ? 7 : 3} maxLength={mode === "capture" ? 8000 : 1000}
              required disabled={pending} className="resize-y font-normal" />
          </label>
          {ask.data === undefined && draft.data === undefined ? (
            <div className="flex flex-wrap gap-2">
              {suggestions.map((example) => (
                <Button key={example} type="button" variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal text-left"
                  disabled={pending} onClick={() => setInput(example)}>{example}</Button>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={internalOnly} onChange={(event) => setInternalOnly(event.target.checked)} disabled={pending} />
              {mode === "answer" ? "Mark question Internal only" : "Mark draft Internal only"}
            </label>
            <Button type="submit" disabled={!canSubmit}>
              <Send aria-hidden /> {settings.submit}
            </Button>
          </div>
          {mode === "answer" && focusNode.error ? <p role="alert" className="text-sm text-destructive">The selected entity is unavailable.</p> : null}
          {pending ? <p role="status" className="text-sm text-muted-foreground">{settings.pending}</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{requestError(error)}</p> : null}
        </form>
      ) : null}
      {available && ask.data ? <AnswerCard workspaceId={workspaceId} answer={ask.data}
        question={ask.variables.question} configuredProvider={provider} /> : null}
      {available && canDraft && draft.data ? (
        <section aria-label="Draft result" className="grid gap-3 rounded-xl border bg-card p-5" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">Change Set ready for review</h2>
            {draft.data.distribution === "internal_only" ? <Badge variant="outline">Internal only</Badge> : null}
          </div>
          <p className="text-sm">Review the draft and approve the changes you want to apply to the graph.</p>
          {draft.data.ignored_lines > 0 ? (
            <p className="text-sm text-muted-foreground">
              {draft.data.ignored_lines} {draft.data.ignored_lines === 1 ? "line was" : "lines were"} skipped. Check the original notes for anything else you want to capture.
            </p>
          ) : null}
          <Button asChild size="sm" className="justify-self-start">
            <Link to="/w/$workspaceId/change-sets" params={{ workspaceId }}
              search={{ proposal: draft.data.change_set_id }}>Review Change Set</Link>
          </Button>
        </section>
      ) : null}
    </div>
  )
}

export function AiRouteComponent() {
  const { workspaceId } = route.useParams()
  const { focus } = route.useSearch()
  return <AskPanel key={`${workspaceId}:${focus ?? ""}`} workspaceId={workspaceId} focus={focus} />
}
