import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowUpRight, FileUp, PanelRightClose, Send } from "lucide-react"
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { changeSetKey, type ChangeSet } from "@/features/changesets/api"
import { useNodesById } from "@/features/entities/api"
import { useMe } from "@/features/session/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"
import { cn } from "@/lib/utils"

import { InlineChangeSet } from "./InlineChangeSet"
import { OctopusAiIcon } from "./OctopusAiIcon"
import { ProjectKickoff } from "./ProjectKickoff"
import { answerCitations, type AnswerEvidence } from "./answerEvidence"

type Answer = components["schemas"]["AskOut"]
type Citation = components["schemas"]["Citation"]
type Advice = NonNullable<Answer["advice"]>

const providerLabel = {
  fake: "Local fake provider",
  anthropic: "Claude",
  local: "Octopus (local, privacy-preserving)",
  disabled: "AI disabled",
}
const providerStatusLabel = {
  fake: "Local fake provider",
  anthropic: "Claude available (opt in below)",
  disabled: "AI disabled",
}

const panelWidthKey = "octopus.ai.panel-width"
const followGraphKey = "octopus.ai.follow-graph"
const defaultWidth = 352
const minWidth = 280
const maxWidth = 720
const widthStep = 24

function readPanelWidth() {
  try {
    const savedWidth = Number(localStorage.getItem(panelWidthKey))
    if (savedWidth >= minWidth && savedWidth <= maxWidth) return savedWidth
  } catch {
    // Local storage can be unavailable in private or restricted contexts.
  }
  return defaultWidth
}

function readFollowGraph() {
  try {
    return localStorage.getItem(followGraphKey) !== "false"
  } catch {
    return true
  }
}

type ChatRequest = components["schemas"]["ChatIn"]
type ChatHistory = components["schemas"]["ChatHistory"]
const noTurns: ChatHistory["turns"] = []

const recordFollowUp = /\b(?:tasks|evidence|attributes|properties)\b.+\b(?:for|to|of|about|on) (?:it|them)[?!.]?$/i
const followUp = /^(?:and\s+)?(?:how (?:are they|is (?:he|she|it|that person)) connected to\b|(?:what (?:do we know )?about|tell me about|describe) (?:them|it|that person)[?!.]?$|(?:who|what) does (?:he|she|it|that person)\b)/i

const examples = [
  "Who leads Education Ontology?",
  "What should we do next for Education Ontology?",
  "Create a Person named Delivery Lead, add it to group Delivery Partner A, and connect it to Education Ontology with Contributes to",
  "Demo PM is now the Delivery Coordinator. Demo FDE B contributes to Education Ontology.",
]

function requestError(error: unknown) {
  return isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)
}

function SourceLink({ workspaceId, citation, inline = false }: { workspaceId: string; citation: Citation; inline?: boolean }) {
  return (
    <Link
      to="/w/$workspaceId/graph"
      params={{ workspaceId }}
      search={{
        focus: citation.focus_node_id,
        citation: citation.kind === "relationship" ? citation.id : undefined,
      }}
      className={cn(
        inline
          ? "text-foreground underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-primary"
          : "inline-flex max-w-full items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent",
      )}
    >
      <span className="min-w-0">{citation.label}</span>
      {inline ? null : <ArrowUpRight aria-hidden className="size-3 shrink-0" />}
    </Link>
  )
}

function AnswerFindings({ workspaceId, findings }: { workspaceId: string; findings: Answer["findings"] }) {
  return (
    <ul className="grid gap-2">
      {findings.map((finding, index) => {
        const source = finding.citations.find((citation) => citation.label === finding.statement)
        const others = finding.citations.filter((citation) => citation !== source)
        return (
          <li key={`${index}:${finding.statement}`} className="grid gap-1.5">
            <p className="whitespace-pre-wrap text-sm font-medium">
              {source ? <SourceLink workspaceId={workspaceId} citation={source} inline /> : finding.statement}
            </p>
            {others.length ? <Sources workspaceId={workspaceId} citations={others} /> : null}
          </li>
        )
      })}
    </ul>
  )
}

function Sources({ workspaceId, citations }: { workspaceId: string; citations: Citation[] }) {
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Sources">
      {citations.map((citation) => (
        <li key={citation.id} className="flex min-w-0 max-w-full items-center">
          <SourceLink workspaceId={workspaceId} citation={citation} />
        </li>
      ))}
    </ul>
  )
}

function AdviceDetails({ workspaceId, advice, findings }: {
  workspaceId: string
  advice: Advice
  findings: Answer["findings"]
}) {
  const moreFindings = findings.filter((finding) => !advice.actions.some((action) => action.rationale === finding.statement))

  return (
    <>
      <h3 className="sr-only">Recommended next steps</h3>
      <ol className="grid gap-3">
        {advice.actions.map((action) => (
          <li key={action.action} className="space-y-2 text-sm">
            <p className="font-medium">{action.action}</p>
            <AnswerFindings workspaceId={workspaceId} findings={[{ statement: action.rationale, citations: action.citations }]} />
          </li>
        ))}
      </ol>
      <details>
        <summary className="w-fit cursor-pointer rounded text-xs text-muted-foreground hover:text-foreground">Recommendation details</summary>
        <div className="mt-3 grid gap-3 text-sm">
          {advice.actions.filter((action) => action.preconditions.length > 0).map((action) => (
            <div key={action.action} className="space-y-1">
              <h3 className="font-semibold">Preconditions</h3>
              <ul className="list-disc space-y-1 pl-4">
                {action.preconditions.map((precondition) => <li key={precondition}>{precondition}</li>)}
              </ul>
            </div>
          ))}
          {advice.unknowns.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="font-semibold">Unknowns</h3>
              <dl className="grid gap-2">
                {advice.unknowns.map((unknown) => (
                  <div key={unknown.question}>
                    <dt>{unknown.question}</dt>
                    <dd className="text-muted-foreground">{unknown.resolution}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          {advice.assumptions.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="font-semibold">Assumptions</h3>
              <ul className="list-disc space-y-1 pl-5">
                {advice.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}
              </ul>
            </div>
          ) : null}
          {advice.alternatives.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="font-semibold">Alternatives</h3>
              <dl className="grid gap-2">
                {advice.alternatives.map((alternative) => (
                  <div key={alternative.option}>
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
              <ul className="list-disc space-y-1 pl-5">
                {advice.would_change_if.map((condition) => <li key={condition}>{condition}</li>)}
              </ul>
            </div>
          ) : null}
          {moreFindings.length ? <AnswerFindings workspaceId={workspaceId} findings={moreFindings} /> : null}
        </div>
      </details>
    </>
  )
}

function AnswerCard({ workspaceId, answer, configuredProvider }: {
  workspaceId: string; answer: Answer; configuredProvider: keyof typeof providerLabel
}) {
  const headings = { unknown: "Unknown", decline: "Outside this preview", answer: "Graph answer", advice: "Graph advice" }

  return (
    <section aria-label="Graph answer" className="grid gap-3 rounded-lg border bg-background p-3">
      <h2 className={answer.findings.length ? "sr-only" : "text-sm font-semibold"}>{headings[answer.kind]}</h2>
      {answer.advice ? <AdviceDetails workspaceId={workspaceId} advice={answer.advice} findings={answer.findings} /> : null}
      {answer.findings.length > 0 && !answer.advice ? <AnswerFindings workspaceId={workspaceId} findings={answer.findings} /> : null}
      {answer.summary ? <p className="whitespace-pre-wrap text-sm">{answer.summary}</p> : null}
      {answer.truncated ? <p className="text-xs text-muted-foreground">The search reached its limit. The workspace may contain more matches.</p> : null}
      {answer.scope.focus_name ? <p className="sr-only">Asked about {answer.scope.focus_name}</p> : null}
      {answer.provider !== configuredProvider ? <Badge variant="outline">{providerLabel[answer.provider]}</Badge> : null}
    </section>
  )
}

const timelineTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: "UTC" })
const timelineActions = { added: "Added", removed: "Removed", updated: "Updated", recorded: "Recorded" }

function TimelineAnswer({ workspaceId, answer }: {
  workspaceId: string
  answer: components["schemas"]["ChatTimeline"]
}) {
  return (
    <section aria-label="Timeline answer" className="grid gap-2 rounded-lg border bg-background p-3 text-sm">
      <h3 className="font-semibold">{answer.title}</h3>
      <p>{answer.message}</p>
      {answer.changes?.length ? (
        <ol className="grid gap-2">
          {answer.changes.map((change) => (
            <li key={`${change.at}:${change.kind}:${change.id}:${change.action}`} className="grid gap-0.5 border-l pl-2">
              <time dateTime={change.at} className="text-xs text-muted-foreground">
                {timelineTime.format(new Date(change.at))} UTC
              </time>
              <p className="text-xs">
                <span className="mr-1 font-medium">{timelineActions[change.action]}</span>
                <Link to="/w/$workspaceId/graph" params={{ workspaceId }}
                  search={(previous) => ({ ...previous, replayAt: change.view_at, replayItem: change.id })}
                  className="underline decoration-muted-foreground/50 underline-offset-4">
                  {change.label}
                </Link>
              </p>
              {change.detail ? <p className="text-xs text-muted-foreground">{change.detail}</p> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {answer.truncated ? <p className="text-xs text-muted-foreground">This recap is partial. Ask about an earlier step or open Time travel for more history.</p> : null}
    </section>
  )
}

function DraftExplanation({ workspaceId, explanation }: {
  workspaceId: string
  explanation: components["schemas"]["ChatDraftExplanation"]
}) {
  return (
    <section aria-label="Opportunity explanation" className="grid gap-2 rounded-lg border bg-background p-3 text-sm">
      <h3 className="font-semibold">{explanation.title}</h3>
      <p>{explanation.message}</p>
      {explanation.passages?.map((quote) => (
        <blockquote key={quote} className="wrap-anywhere whitespace-pre-wrap border-l-2 pl-2 text-xs text-muted-foreground">
          {quote}
        </blockquote>
      ))}
      {explanation.sources?.length ? (
        <ul aria-label="Graph sources" className="flex flex-wrap gap-2">
          {explanation.sources.map((source) => (
            <li key={source.id}>
              <Link to="/w/$workspaceId/graph" params={{ workspaceId }} search={{ focus: source.id }}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-accent">
                {source.label}<ArrowUpRight aria-hidden className="size-3 shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {explanation.open_questions?.length ? (
        <div className="grid gap-1 text-xs">
          <p className="font-medium">Open questions</p>
          <ul className="list-disc pl-4">
            {explanation.open_questions.map((question) => <li key={question}>{question}</li>)}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

function DraftCard({ workspaceId, draft, canApply, onApplied }: {
  workspaceId: string
  draft: components["schemas"]["ProposalReceipt"]
  canApply: boolean
  onApplied: (proposal: ChangeSet) => void
}) {
  return (
    <section aria-label="Draft result" className="grid gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Change Set ready for review</h3>
      </div>
      {draft.ignored_lines > 0 ? (
        <p className="text-sm text-muted-foreground">
          {draft.ignored_lines} {draft.ignored_lines === 1 ? "line was" : "lines were"} skipped. Check the original notes for anything else you want to capture.
        </p>
      ) : null}
      <InlineChangeSet workspaceId={workspaceId} changeSetId={draft.change_set_id} canApply={canApply} onApplied={onApplied} />
    </section>
  )
}

export function AiPanel({ workspaceId, selection, open, onClose, onAnswerEvidence, historical = false }: {
  workspaceId: string
  selection?: string
  historical?: boolean
  open: boolean
  onClose: () => void
  onAnswerEvidence: (evidence: AnswerEvidence) => void
}) {
  const workspace = useWorkspace(workspaceId)
  const queryClient = useQueryClient()
  const [clearedFor, setClearedFor] = useState<string>()
  const focus = clearedFor === selection ? undefined : selection
  const ids = focus ? [focus] : []
  const focusNode = useNodesById(workspaceId, ids, { enabled: ids.length > 0 })
  const [input, setInput] = useState("")
  const [chatConsent, setChatConsent] = useState(() => ({ workspaceId, enabled: false }))
  const useClaudeForChat = chatConsent.workspaceId === workspaceId && chatConsent.enabled
  const [useClaudeForNotes, setUseClaudeForNotes] = useState(false)
  const [followGraph, setFollowGraph] = useState(readFollowGraph)
  const followGraphRef = useRef(followGraph)

  function toggleFollowGraph() {
    const next = !followGraphRef.current
    followGraphRef.current = next
    setFollowGraph(next)
    try {
      localStorage.setItem(followGraphKey, String(next))
    } catch {
      // The switch still applies for the open panel.
    }
  }
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const [preferredWidth, setPreferredWidth] = useState(readPanelWidth)
  const [availableWidth, setAvailableWidth] = useState(maxWidth)
  const width = Math.min(preferredWidth, availableWidth)

  useEffect(() => {
    const container = panel.current?.parentElement
    if (!container || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      const containerWidth = entry.contentRect.width
      if (containerWidth > 0) {
        setAvailableWidth(Math.max(minWidth, Math.min(maxWidth, Math.floor(containerWidth * 0.6))))
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(panelWidthKey, String(preferredWidth))
    } catch {
      // The panel can still be resized for the current session.
    }
  }, [preferredWidth])

  function resizePanel(nextWidth: number) {
    setPreferredWidth(Math.max(minWidth, Math.min(availableWidth, Math.round(nextWidth))))
  }

  const scope = { path: { workspace_id: workspaceId } }
  const synthetic = workspace.data?.data_flag === "synthetic"
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
    enabled: synthetic,
  })
  const userId = useMe().data?.id
  const historyKey = [...workspaceKeys.all(workspaceId), "ai", "history", userId] as const
  const history = useQuery({
    queryKey: historyKey,
    queryFn: ({ signal }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/chat/history", {
      params: scope, signal,
    })),
    enabled: synthetic && open && !!userId && !!status.data && status.data.provider !== "disabled",
  })
  const turns = history.data?.turns ?? noTurns
  const clearHistory = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/workspaces/{workspace_id}/ai/chat/history", { params: scope })),
    onSuccess: async (cleared) => {
      await queryClient.cancelQueries({ queryKey: historyKey })
      queryClient.setQueryData(historyKey, cleared)
      setInput("")
      onAnswerEvidence({ id: crypto.randomUUID(), citations: [] })
    },
  })
  const chat = useMutation({
    mutationFn: (body: ChatRequest) => unwrap(api.POST("/api/v1/workspaces/{workspace_id}/ai/chat", { params: scope, body })),
    onSuccess: async (result, body) => {
      await queryClient.cancelQueries({ queryKey: historyKey })
      queryClient.setQueryData<ChatHistory>(historyKey, (previous) => {
        if (!previous || previous.generation !== body.history_generation) return previous
        const seen = previous.turns.filter((turn) => turn.id !== body.request_id)
        return {
          ...previous,
          turns: [...seen, { id: body.request_id, message: body.request, result, selection: body.selection_id }].slice(-50),
        }
      })
      setInput("")
      if (result.kind === "draft") {
        void queryClient.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "change-sets"] })
      }
      if (result.kind === "draft" && followGraphRef.current) {
        const citations = result.draft.evidence_node_ids?.map((id) => ({ kind: "node" as const, id })) ?? []
        if (citations.length) onAnswerEvidence({ id: body.request_id, citations })
      }
      if (result.kind === "draft_explanation" && followGraphRef.current) {
        const citations = (result.sources ?? []).map(({ id }) => ({ kind: "node" as const, id }))
        if (citations.length) onAnswerEvidence({ id: body.request_id, citations })
      }
      if (result.kind === "answer" && followGraphRef.current) {
        const citations = answerCitations(result.answer)
        if (citations.length) onAnswerEvidence({ id: body.request_id, citations })
      }
    },
    onError: (error, body) => {
      if (!isApiError(error, "version_conflict")) return
      void queryClient.invalidateQueries({ queryKey: historyKey })
      if (body.draft_context) {
        void queryClient.invalidateQueries({
          queryKey: changeSetKey(workspaceId, body.draft_context.change_set_id),
        })
      }
    },
    gcTime: 0,
  })

  const messages = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || turns.length === 0) return
    const viewport = messages.current
    const latest = viewport?.querySelector("[role=log]")?.lastElementChild?.querySelector("[data-ai-reply]")
    if (viewport && latest) {
      viewport.scrollTo?.({ top: viewport.scrollTop + latest.getBoundingClientRect().top - viewport.getBoundingClientRect().top })
    }
  }, [open, turns])

  const latestDraftTurns = new Map<string, { turnId: string; ignoredLines: number }>()
  for (const { id, result } of turns) {
    if (result.kind === "draft") {
      const previous = latestDraftTurns.get(result.draft.change_set_id)
      latestDraftTurns.set(result.draft.change_set_id, {
        turnId: id,
        ignoredLines: previous?.ignoredLines ?? result.draft.ignored_lines,
      })
    }
  }

  const focusName = focusNode.data?.[0]?.display_name
  const canDraft = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const pending = chat.isPending || clearHistory.isPending
  const provider = status.data?.provider
  const available = synthetic && !status.isError && provider !== undefined && provider !== "disabled"
  const value = input.trim()
  const generation = history.data?.generation
  const ready = available && generation !== undefined && !history.isError && !pending
  const canSubmit = ready && Boolean(value)
  const suggestions = canDraft ? examples : examples.slice(0, 2)

  function submit(event: FormEvent) {
    event.preventDefault()
    send(value)
  }

  function send(message: string) {
    if (!ready || !message) return
    const last = turns.findLast((turn) => turn.result.kind !== "clarification")
    const previousAnswer = last?.result.kind === "answer" ? last.result.answer : undefined
    const followUpFocus = (last?.selection ?? undefined) === focus ? previousAnswer?.follow_up_node_id : undefined
    const requestFocus = followUp.test(message) || recordFollowUp.test(message) ? followUpFocus ?? focus : focus
    const lastDraft = turns.findLast((turn) => turn.result.kind === "draft")?.result
    const draft = lastDraft?.kind === "draft" ? lastDraft.draft : undefined
    const cache = draft && queryClient.getQueryState<ChangeSet>(changeSetKey(workspaceId, draft.change_set_id))
    const draftContext = draft ? {
      change_set_id: draft.change_set_id,
      fingerprint: (!cache?.isInvalidated && cache?.data?.fingerprint) || draft.fingerprint,
    } : undefined
    const timelineBefore = last?.result.kind === "timeline" ? last.result.previous_before : undefined
    const allowModelCapture = canDraft && provider === "anthropic" && useClaudeForNotes
    const previous = chat.variables
    const retryId = chat.isError && previous?.request === message &&
      previous.focus_node_id === requestFocus && previous.allow_model_capture === allowModelCapture &&
      previous.allow_chat_to_claude === (provider === "anthropic" && useClaudeForChat) &&
      previous.timeline_before === timelineBefore && previous.history_generation === generation && previous.selection_id === focus &&
      previous.draft_context?.change_set_id === draftContext?.change_set_id &&
      previous.draft_context?.fingerprint === draftContext?.fingerprint
      ? previous.request_id : undefined
    chat.mutate({
      request: message,
      request_id: retryId ?? crypto.randomUUID(),
      internal_only: false,
      allow_chat_to_claude: provider === "anthropic" && useClaudeForChat,
      allow_model_capture: allowModelCapture,
      focus_node_id: requestFocus,
      draft_context: draftContext,
      history_generation: generation,
      timeline_before: timelineBefore,
      selection_id: focus,
    })
  }

  return (
    <aside ref={panel} id="octopus-ai" aria-labelledby="octopus-ai-title" hidden={!open}
      style={{ "--ai-panel-width": `${width}px` } as CSSProperties}
      className={cn("absolute inset-y-0 right-0 z-20 min-h-0 min-w-0 w-full max-w-96 shrink-0 flex-col border-l bg-card wrap-anywhere shadow-lg lg:relative lg:w-(--ai-panel-width) lg:max-w-[60%] lg:shadow-none",
        open ? "flex" : "hidden")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation()
          onClose()
        }
      }}>
      <div role="separator" tabIndex={0} aria-label="Resize Octopus AI panel" aria-orientation="vertical"
        aria-valuemin={minWidth} aria-valuemax={availableWidth} aria-valuenow={width}
        className="group absolute inset-y-0 left-0 z-10 hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center focus-visible:bg-accent focus-visible:outline-none lg:flex"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width }
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (start?.pointerId === event.pointerId) {
            resizePanel(start.startWidth + start.startX - event.clientX)
          }
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId === event.pointerId) drag.current = null
        }}
        onKeyDown={(event) => {
          switch (event.key) {
            case "ArrowLeft":
              resizePanel(width + widthStep)
              break
            case "ArrowRight":
              resizePanel(width - widthStep)
              break
            case "Home":
              resizePanel(minWidth)
              break
            case "End":
              resizePanel(availableWidth)
              break
            default: return
          }
          event.preventDefault()
          event.stopPropagation()
        }}>
        <span aria-hidden className="h-8 w-1 rounded-full bg-muted-foreground/40 group-hover:bg-primary group-focus-visible:bg-primary" />
      </div>
      <header className="grid shrink-0 gap-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h2 id="octopus-ai-title" tabIndex={-1} className="mr-auto flex min-w-0 items-center gap-2 text-base font-semibold">
            <OctopusAiIcon />
            <span>Octopus AI</span>
          </h2>
          {provider ? <Badge variant="outline">{providerStatusLabel[provider]}</Badge> : null}
          <Button size="icon-sm" variant="ghost" aria-label="Close Octopus AI" onClick={onClose}>
            <PanelRightClose aria-hidden />
          </Button>
        </div>
        {historical ? <p className="text-xs text-muted-foreground">Chat uses the live graph. Use the timeline to summarize recorded changes.</p> : null}
        <button type="button" role="switch" aria-checked={followGraph && !historical} disabled={historical} onClick={toggleFollowGraph}
          className="flex w-fit items-center gap-2 rounded-md text-left text-xs font-medium">
          <span aria-hidden="true" className={cn("flex h-4 w-7 shrink-0 items-center rounded-full px-0.5", followGraph ? "bg-primary" : "bg-muted-foreground")}>
            <span className={cn("size-3 rounded-full bg-white transition-transform motion-reduce:transition-none", followGraph && "translate-x-3")} />
          </span>
          Follow answers on graph
        </button>
        {available && canDraft ? (
          <div className="flex flex-wrap gap-1">
            <ProjectKickoff workspaceId={workspaceId} claude={provider === "anthropic"} admin={workspace.data?.role === "admin"} />
            <Button asChild size="sm" variant="ghost" className="h-7 justify-start px-1.5">
              <Link to="/w/$workspaceId/import" params={{ workspaceId }}><FileUp aria-hidden /> Import a file</Link>
            </Button>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs" aria-label="Question scope">
          <Badge variant="secondary" className="h-auto min-h-5 min-w-0 max-w-full whitespace-normal">
            {focus ? focusName ?? "Selected entity" : "Whole workspace"}
          </Badge>
          {available ? (
            <button type="button" className="shrink-0 rounded underline underline-offset-2" disabled={!ready}
              onClick={() => send("What changed since my last login?")}>
              Since my last login
            </button>
          ) : null}
          {turns.length ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <button type="button" className="ml-auto shrink-0 rounded underline underline-offset-2" disabled={pending}>
                  Clear chat
                </button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Clear this chat?</AlertDialogTitle>
                  <AlertDialogDescription>Deletes your saved conversation in this workspace. Change Sets remain available under the user menu.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction variant="destructive" onClick={() => clearHistory.mutate()}>Clear chat</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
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
        {available && history.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading chat…</p> : null}
        {available && history.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">{requestError(history.error)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()}>Retry chat history</Button>
          </div>
        ) : null}
        {clearHistory.error ? <p role="alert" className="text-sm text-destructive">{requestError(clearHistory.error)}</p> : null}
        {synthetic && provider === "disabled" ? (
          <p role="status" className="text-sm text-muted-foreground">Octopus AI is disabled for this deployment.</p>
        ) : null}
        {available && turns.length > 0 ? (
          <div role="log" aria-label="Octopus AI conversation" className="grid gap-4">
            {turns.map(({ id, message, result }) => (
              <div key={id} className="grid gap-2">
                <p className="max-w-[90%] justify-self-end whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{message}</p>
                <div data-ai-reply>
                  {result.kind === "answer" ? (
                    <AnswerCard workspaceId={workspaceId} answer={result.answer} configuredProvider={provider} />
                  ) : result.kind === "timeline" ? (
                    <TimelineAnswer workspaceId={workspaceId} answer={result} />
                  ) : result.kind === "draft_explanation" ? (
                    <DraftExplanation workspaceId={workspaceId} explanation={result} />
                  ) : result.kind === "draft" ? (
                    latestDraftTurns.get(result.draft.change_set_id)?.turnId === id ? (
                    <DraftCard workspaceId={workspaceId} canApply={canDraft}
                      draft={{
                        ...result.draft,
                        ignored_lines: latestDraftTurns.get(result.draft.change_set_id)?.ignoredLines ?? 0,
                      }}
                      onApplied={(proposal) => {
                        const citations = (proposal.application?.effects ?? []).flatMap(({ kind, id }) =>
                          kind === "task" ? [] : [{ kind, id }],
                        )
                        if (followGraphRef.current && citations.length) onAnswerEvidence({ id: proposal.id, citations })
                      }} />
                    ) : null
                  ) : (
                    <p className="whitespace-pre-wrap rounded-lg border bg-background p-3 text-sm">{result.message}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {available && history.isSuccess && turns.length === 0 ? (
          <div className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              {canDraft ? "Ask about the graph, describe a change, or paste meeting notes." : "Ask about the graph."}
            </p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((example) => (
                <Button key={example} type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full justify-start py-1.5 text-left whitespace-normal"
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
          <div className="flex flex-wrap items-center justify-end gap-2">
            {provider === "anthropic" ? (
              <label className="mr-auto grid gap-1 text-xs">
                <span className="flex items-center gap-2">
                  <input type="checkbox" checked={useClaudeForChat} disabled={pending}
                    onChange={(event) => setChatConsent({ workspaceId, enabled: event.target.checked })} />
                  Send chat text and eligible Standard graph context to Claude
                </span>
                <span className="pl-5 text-muted-foreground">
                  Off by default. Any free text sent while on, including pasted notes routed as chat, may be sent.
                  Claude can use bounded, read-only graph tools; only Standard findings are sent. Internal Only answers stay local.
                  Note extraction has a separate opt-in.
                </span>
              </label>
            ) : null}
            {canDraft && provider === "anthropic" ? (
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={useClaudeForNotes} disabled={pending}
                  onChange={(event) => setUseClaudeForNotes(event.target.checked)} />
                Send synthetic notes to Claude when local capture finds no changes
              </label>
            ) : null}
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
