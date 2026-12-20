import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowUpRight, ChevronDown, LocateFixed, Mic, PanelRightClose, Paperclip, Send } from "lucide-react"
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type ChangeSet } from "@/features/changesets/api"
import { useNodes, useNodesById } from "@/features/entities/api"
import { useMe } from "@/features/session/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"
import { cn } from "@/lib/utils"

import { InlineChangeSet } from "./InlineChangeSet"
import { answerCitations, type AnswerEvidence } from "./answerEvidence"
import { chatExamples } from "./examples"
import { CHAT_MODELS, useChatModel, type ChatModel } from "./models"
import { useDictation } from "./useDictation"

type Answer = components["schemas"]["AskOut"]
type Citation = components["schemas"]["Citation"]
type ChatRequest = components["schemas"]["ChatIn"]
type ChatHistory = components["schemas"]["ChatHistory"]
const noTurns: ChatHistory["turns"] = []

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


function requestError(error: unknown) {
  return isApiError(error) ? error.detail || errorMessage(error) : errorMessage(error)
}

function SourceLink({ workspaceId, citation, inline = false }: { workspaceId: string; citation: Citation; inline?: boolean }) {
  const className = cn(
    inline
      ? "text-foreground underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-primary"
      : "inline-flex max-w-full items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent",
  )
  const content = (
    <>
      <span className="min-w-0">{citation.label}</span>
      {inline ? null : <ArrowUpRight aria-hidden className="size-3 shrink-0" />}
    </>
  )
  // A client entry is workspace context, not a graph record: it opens on the Client page.
  if (citation.kind === "client_entry" || !citation.focus_node_id) {
    return (
      <Link to="/w/$workspaceId/client" params={{ workspaceId }} hash={`client-entry-${citation.id}`} className={className}>
        {content}
      </Link>
    )
  }
  return (
    <Link
      to="/w/$workspaceId/graph"
      params={{ workspaceId }}
      search={{
        focus: citation.focus_node_id,
        citation: citation.kind === "relationship" ? citation.id : undefined,
      }}
      className={className}
    >
      {content}
    </Link>
  )
}

function AnswerSources({ workspaceId, findings }: { workspaceId: string; findings: Answer["findings"] }) {
  return (
    <div className="grid gap-2 border-t pt-2">
      <h3 className="text-xs font-medium text-muted-foreground">Sources</h3>
      <ul aria-label="Sources" className="grid gap-2">
        {findings.map((finding, index) => {
          const source = finding.citations.find((citation) => citation.label === finding.statement)
          const others = finding.citations.filter((citation) => citation !== source)
          return (
            <li key={`${index}:${finding.statement}`} className="grid gap-1.5">
              <p className="whitespace-pre-wrap text-xs">
                {source ? <SourceLink workspaceId={workspaceId} citation={source} inline /> : finding.statement}
              </p>
              {others.length ? (
                <ul className="flex flex-wrap gap-2" aria-label="Citations">
                  {others.map((citation) => (
                    <li key={citation.id} className="flex min-w-0 max-w-full items-center">
                      <SourceLink workspaceId={workspaceId} citation={citation} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const INLINE_SOURCE = /\[([^\]\n]+)\]\(cite:(\d+)\)/g

function sourceCitation(finding: Answer["findings"][number]) {
  return finding.citations.find((citation) => citation.label === finding.statement) ?? finding.citations[0]
}

// Claude links the words a fact supports as [text](cite:N); N indexes the answer's findings.
function renderAnswerText({ workspaceId, answer }: { workspaceId: string; answer: Answer }) {
  const parts: ReactNode[] = []
  let last = 0
  let linked = 0
  for (const match of answer.summary.matchAll(INLINE_SOURCE)) {
    const citation = answer.findings[Number(match[2])] && sourceCitation(answer.findings[Number(match[2])])
    parts.push(answer.summary.slice(last, match.index))
    parts.push(citation
      ? <SourceLink key={match.index} workspaceId={workspaceId} citation={{ ...citation, label: match[1] }} inline />
      : match[1])
    if (citation) linked += 1
    last = match.index + match[0].length
  }
  parts.push(answer.summary.slice(last))
  return { linked, node: <p className="whitespace-pre-wrap text-sm">{parts}</p> }
}

export function AnswerCard({ workspaceId, answer }: { workspaceId: string; answer: Answer }) {
  const text = answer.summary ? renderAnswerText({ workspaceId, answer }) : null
  return (
    <section aria-label="Claude's answer" className="grid gap-3 rounded-lg border bg-background p-3">
      {text?.node}
      {answer.findings.length > 0 && !text?.linked ? <AnswerSources workspaceId={workspaceId} findings={answer.findings} /> : null}
      {answer.truncated ? <p className="text-xs text-muted-foreground">The search reached its limit. The workspace may contain more matches.</p> : null}
    </section>
  )
}

function DraftCard({ workspaceId, draft, message, canApply, onApplied }: {
  workspaceId: string
  draft: components["schemas"]["ProposalReceipt"]
  message?: string | null
  canApply: boolean
  onApplied: (proposal: ChangeSet) => void
}) {
  return (
    <section aria-label="Draft result" className="grid gap-3 rounded-lg border bg-background p-3">
      {message ? <p className="whitespace-pre-wrap text-sm">{message}</p> : null}
      <h3 className="text-sm font-semibold">{draft.title || "Change Set ready for review"}</h3>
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
  const dictation = useDictation(input, setInput)
  const [model, setModel] = useChatModel()
  const modelLabel = CHAT_MODELS.find((choice) => choice.key === model)?.label ?? "Auto"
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

  // Other side panels (the graph inspector) match Octopilot's width.
  useEffect(() => {
    document.documentElement.style.setProperty("--octopilot-width", `${width}px`)
  }, [width])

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
  const status = useQuery({
    queryKey: [...workspaceKeys.all(workspaceId), "ai", "status"],
    queryFn: () => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/status", { params: scope })),
  })
  const userId = useMe().data?.id
  const historyKey = [...workspaceKeys.all(workspaceId), "ai", "history", userId] as const
  const history = useQuery({
    queryKey: historyKey,
    queryFn: ({ signal }) => unwrap(api.GET("/api/v1/workspaces/{workspace_id}/ai/chat/history", {
      params: scope, signal,
    })),
    enabled: open && !!userId && !!status.data && status.data.provider !== "disabled",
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
      if (result.kind === "answer" && followGraphRef.current) {
        const citations = answerCitations(result.answer)
        if (citations.length) onAnswerEvidence({ id: body.request_id, citations })
      }
    },
    onError: (error) => {
      if (isApiError(error, "version_conflict")) void queryClient.invalidateQueries({ queryKey: historyKey })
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

  // Only the latest reply for a Change Set shows its review controls.
  const latestDraftTurns = new Map<string, string>()
  for (const { id, result } of turns) {
    if (result.kind === "draft") latestDraftTurns.set(result.draft.change_set_id, id)
  }

  const focusName = focusNode.data?.[0]?.display_name
  const canDraft = workspace.data?.role === "admin" || workspace.data?.role === "editor"
  const pending = chat.isPending || clearHistory.isPending
  const provider = status.data?.provider
  const available = !status.isError && provider !== undefined && provider !== "disabled"
  const value = input.trim()
  const generation = history.data?.generation
  const ready = available && generation !== undefined && !history.isError && !pending
  const canSubmit = ready && Boolean(value)
  const sampleRecords = useNodes(workspaceId, { type: null, q: "", includeArchived: false, excludeOpportunities: true, excludeBuiltIn: true },
    { enabled: open && turns.length === 0 })
  const suggestions = chatExamples(sampleRecords.data?.pages[0]?.items ?? [], focusName, canDraft)

  function submit(event: FormEvent) {
    event.preventDefault()
    send(value)
  }

  function send(message: string) {
    if (!ready || !message) return
    dictation.stop()
    const previous = chat.variables
    // A retry after an error reuses the request id so the server can deduplicate it.
    const retryId = chat.isError && previous?.request === message &&
      previous.focus_node_id === focus && previous.history_generation === generation &&
      previous.selection_id === focus
      ? previous.request_id : undefined
    chat.mutate({
      request: message,
      request_id: retryId ?? crypto.randomUUID(),
      focus_node_id: focus,
      history_generation: generation,
      selection_id: focus,
      model,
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
      <div role="separator" tabIndex={0} aria-label="Resize Octopilot panel" aria-orientation="vertical"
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
        {/* The toolbar's "Ask Octopilot" button already names the panel: the heading is for screen readers. */}
        <h2 id="octopus-ai-title" tabIndex={-1} className="sr-only">Octopilot</h2>
        <div className="flex min-h-7 min-w-0 items-center gap-2 text-xs">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            {available && focus ? (
              <Badge variant="secondary" className="h-auto min-h-5 min-w-0 max-w-full whitespace-normal" aria-label="Focused entity">
                {focusName ?? "Selected entity"}
              </Badge>
            ) : null}
            {available && selection ? (
              <button type="button" className="shrink-0 rounded underline underline-offset-2" disabled={pending}
                onClick={() => setClearedFor(focus ? selection : undefined)}>
                {focus ? "Clear selection" : "Use graph selection"}
              </button>
            ) : null}
            {available && turns.length ? (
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
          </div>
          <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label="Close Octopilot" onClick={onClose}>
            <PanelRightClose aria-hidden />
          </Button>
        </div>
        {historical ? <p className="text-xs text-muted-foreground">Chat uses the live graph. Use the timeline to summarize recorded changes.</p> : null}
      </header>

      <div ref={messages} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {status.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">Loading Octopilot…</p>
        ) : null}
        {status.isError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">{requestError(status.error)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void status.refetch()}>Retry</Button>
          </div>
        ) : null}
        {available && provider === "fake" ? (
          <p role="status" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            Claude is not configured for this deployment, so Octopilot cannot answer yet. Ask an administrator to configure it.
          </p>
        ) : null}
        {available && history.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading chat…</p> : null}
        {available && history.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">{requestError(history.error)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()}>Retry chat history</Button>
          </div>
        ) : null}
        {clearHistory.error ? <p role="alert" className="text-sm text-destructive">{requestError(clearHistory.error)}</p> : null}
        {provider === "disabled" ? (
          <p role="status" className="text-sm text-muted-foreground">Octopilot is disabled for this deployment.</p>
        ) : null}
        {available && turns.length > 0 ? (
          <div role="log" aria-label="Octopilot conversation" className="grid gap-4">
            {turns.map(({ id, message, result }) => (
              <div key={id} className="grid gap-2">
                <p className="max-w-[90%] justify-self-end whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{message}</p>
                <div data-ai-reply>
                  {result.kind === "answer" ? (
                    <AnswerCard workspaceId={workspaceId} answer={result.answer} />
                  ) : result.kind === "draft" ? (
                    latestDraftTurns.get(result.draft.change_set_id) === id ? (
                      <DraftCard workspaceId={workspaceId} canApply={canDraft} draft={result.draft} message={result.message}
                        onApplied={(proposal) => {
                          const citations = (proposal.application?.effects ?? []).flatMap(({ kind, id }) =>
                            kind === "task" || kind === "note" ? [] : [{ kind, id }],
                          )
                          if (followGraphRef.current && citations.length) onAnswerEvidence({ id: proposal.id, citations })
                        }} />
                    ) : result.message ? (
                      <p className="whitespace-pre-wrap rounded-lg border bg-background p-3 text-sm">{result.message}</p>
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
        <form onSubmit={submit} className="grid shrink-0 gap-1.5 border-t bg-card px-3 pt-1.5 pb-3">
          <div className="-mx-1 flex flex-wrap items-center gap-0.5">
            {canDraft ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild size="icon-xs" variant="ghost" className="text-muted-foreground hover:text-foreground">
                    <Link to="/w/$workspaceId/import" params={{ workspaceId }} aria-label="Attach file to update the graph"><Paperclip aria-hidden className="size-3.5" /></Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Attach file to update the graph</TooltipContent>
              </Tooltip>
            ) : null}
            {dictation.supported ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-xs" variant={dictation.listening ? "default" : "ghost"}
                    className={cn(!dictation.listening && "text-muted-foreground hover:text-foreground", dictation.listening && "animate-pulse motion-reduce:animate-none")}
                    aria-label={dictation.listening ? "Stop dictating" : "Dictate"} aria-pressed={dictation.listening}
                    disabled={pending} onClick={dictation.toggle}>
                    <Mic aria-hidden className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-60">
                  {dictation.listening ? "Listening… click to stop" : "Dictate. Your browser's speech service (Google in Chrome) hears the audio."}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="Follow answers on graph"
                  aria-pressed={followGraph && !historical} disabled={historical} onClick={toggleFollowGraph}
                  className={cn("ml-auto", followGraph && !historical ? "bg-ink-soft text-ink-text hover:bg-ink-soft hover:text-ink-text" : "text-muted-foreground hover:text-foreground")}>
                  <LocateFixed aria-hidden className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Follow answers on graph</TooltipContent>
            </Tooltip>
            {provider === "anthropic" ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" variant="ghost" className="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                    aria-label={`Model: ${modelLabel}`}>
                    {modelLabel}
                    <ChevronDown aria-hidden className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuRadioGroup value={model} onValueChange={(value) => setModel(value as ChatModel)}>
                    {CHAT_MODELS.map((choice) => (
                      <DropdownMenuRadioItem key={choice.key} value={choice.key} className="items-start py-1.5">
                        <span className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium">{choice.label}</span>
                          <span className="text-xs whitespace-normal text-muted-foreground">{choice.hint}</span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          <label className="grid text-sm font-medium">
            <span className="sr-only">Message</span>
            <Textarea value={input} placeholder={`Ask about your graph${canDraft ? " or tell me what to change" : ""}…`} onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
              rows={3} maxLength={2000} required disabled={pending}
              className="max-h-[30svh] resize-y overflow-y-auto font-normal" />
          </label>
          <div className="flex items-center justify-end">
            <Button type="submit" size="sm" disabled={!canSubmit}>
              <Send aria-hidden /> Send
            </Button>
          </div>
          {focusNode.error ? <p role="alert" className="text-sm text-destructive">The selected entity is unavailable.</p> : null}
          {pending ? <p role="status" className="text-sm text-muted-foreground">Thinking…</p> : null}
          {dictation.error ? <p role="alert" className="text-sm text-destructive">{dictation.error}</p> : null}
          {chat.error ? <p role="alert" className="text-sm text-destructive">{requestError(chat.error)}</p> : null}
        </form>
      ) : null}
    </aside>
  )
}
