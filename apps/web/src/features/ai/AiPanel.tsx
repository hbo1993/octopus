import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowUp, ArrowUpRight, ChevronDown, X, CirclePlus, FileText, GitPullRequestDraft, Globe, Hash, LocateFixed, MessageSquareText, Mic, PanelRightClose, Paperclip, SquarePen, Waypoints } from "lucide-react"
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react"

import { api, unwrap } from "@/api/client"
import { errorMessage, isApiError } from "@/api/problem"
import type { components } from "@/api/schema"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { type ChangeSet } from "@/features/changesets/api"
import { useNodes, useNodesById } from "@/features/entities/api"
import { useNodeTypes } from "@/features/ontology/api"
import { useMe } from "@/features/session/api"
import { useWorkspace, workspaceKeys } from "@/features/workspaces/api"
import { cn } from "@/lib/utils"

import { EntityGlyph } from "@/features/graph/EntityGlyph"

import { InlineChangeSet } from "./InlineChangeSet"
import { OctopusAiIcon } from "./OctopusAiIcon"
import { answerCitations, type AnswerEvidence } from "./answerEvidence"
import { chatExamples, type SuggestionKind } from "./examples"

/** The built-in opportunity type's system key (MEDPICC), like the built-in event and milestone flags. */
const OPPORTUNITY_TYPE_KEY = "opportunity"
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

/** Octopilot's width per layout: alone beside the graph, or beside the graph and the inspector. */
const withInspectorWidthKey = `${panelWidthKey}:with-inspector`

/**
 * Widths the user set by dragging, per layout. Earlier versions saved the 352 px default on every visit,
 * so that exact value on the old key counts as "not chosen" and the proportional default applies.
 */
function readSavedWidths(): Record<string, number> {
  const saved: Record<string, number> = {}
  try {
    for (const key of [panelWidthKey, withInspectorWidthKey]) {
      const value = Number(localStorage.getItem(key))
      if (value >= minWidth && value <= maxWidth && !(key === panelWidthKey && value === defaultWidth)) saved[key] = value
    }
  } catch {
    // Local storage can be unavailable in private or restricted contexts.
  }
  return saved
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
      ? "font-medium text-ink-text underline decoration-ink-text/30 underline-offset-[3px] transition-colors hover:decoration-ink-text"
      : "inline-flex max-w-full items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 text-xs text-ink-text transition-colors hover:border-ink-text/30 hover:bg-ink-soft",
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
    <div className="grid gap-2 border-t pt-2.5">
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
const WEB_LINK = /\[([^\]\n]+)\]\((https:\/\/[^\s()<>]+)\)/g

/**
 * Web links in Octopilot's text, [words](https://…). Only the URLs the server vetted for this reply
 * (`web_sources`: pages its web search returned, ADR-0028) become links, opening in a new tab as an
 * external source; any other link shows as its words only.
 */
function withWebLinks(text: string, sources: readonly string[] = []): ReactNode[] {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(WEB_LINK)) {
    parts.push(text.slice(last, match.index))
    let host = ""
    if (sources.includes(match[2]!)) {
      try { host = new URL(match[2]!).hostname } catch { /* plain text below */ }
    }
    parts.push(host
      ? <a key={`${match.index}-${match[2]}`} href={match[2]} target="_blank" rel="noopener noreferrer nofollow"
          title={`External source: ${host}`}
          className="inline-flex items-baseline gap-0.5 font-medium text-ink-text underline decoration-ink-text/40 underline-offset-2 hover:decoration-ink-text">
          {match[1]}<Globe aria-hidden className="size-3 self-center" /><span className="sr-only"> (external source: {host}, opens in a new tab)</span>
        </a>
      : match[1])
    last = match.index + match[0].length
  }
  parts.push(text.slice(last))
  return parts
}

function sourceCitation(finding: Answer["findings"][number]) {
  return finding.citations.find((citation) => citation.label === finding.statement) ?? finding.citations[0]
}

// Claude links the words a fact supports as [text](cite:N); N indexes the answer's findings.
function renderAnswerText({ workspaceId, answer, webSources }: { workspaceId: string; answer: Answer; webSources: readonly string[] }) {
  const parts: ReactNode[] = []
  let last = 0
  let linked = 0
  for (const match of answer.summary.matchAll(INLINE_SOURCE)) {
    const citation = answer.findings[Number(match[2])] && sourceCitation(answer.findings[Number(match[2])])
    parts.push(...withWebLinks(answer.summary.slice(last, match.index), webSources))
    parts.push(citation
      ? <SourceLink key={match.index} workspaceId={workspaceId} citation={{ ...citation, label: match[1] }} inline />
      : match[1])
    if (citation) linked += 1
    last = match.index + match[0].length
  }
  parts.push(...withWebLinks(answer.summary.slice(last), webSources))
  return { linked, node: <p className="whitespace-pre-wrap text-sm leading-[1.6]">{parts}</p> }
}

export function AnswerCard({ workspaceId, answer, webSources = [] }: { workspaceId: string; answer: Answer; webSources?: readonly string[] }) {
  const text = answer.summary ? renderAnswerText({ workspaceId, answer, webSources }) : null
  return (
    <section aria-label="Claude's answer" className="grid gap-3">
      {text?.node}
      {answer.findings.length > 0 && !text?.linked ? <AnswerSources workspaceId={workspaceId} findings={answer.findings} /> : null}
      {answer.truncated ? <p className="text-xs text-muted-foreground">The search reached its limit. The workspace may contain more matches.</p> : null}
    </section>
  )
}

function DraftCard({ workspaceId, draft, message, webSources, canApply, onApplied }: {
  workspaceId: string
  webSources: readonly string[]
  draft: components["schemas"]["ProposalReceipt"]
  message?: string | null
  canApply: boolean
  onApplied: (proposal: ChangeSet) => void
}) {
  return (
    <section aria-label="Draft result" className="grid gap-3">
      {message ? <p className="whitespace-pre-wrap text-sm leading-[1.6]">{withWebLinks(message, webSources)}</p> : null}
      <div className="grid gap-2.5 rounded-xl border bg-card p-3 shadow-xs">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <span aria-hidden className="grid size-5 place-items-center rounded-md bg-ink-soft text-ink-text"><GitPullRequestDraft className="size-3" /></span>
          {draft.title || "Change Set ready for review"}
        </h3>
        <InlineChangeSet workspaceId={workspaceId} changeSetId={draft.change_set_id} canApply={canApply} onApplied={onApplied} />
      </div>
    </section>
  )
}

/** An icon for a suggestion row, by what it asks Octopilot to do (summarize, connections, counts, a change). */
const SUGGESTION_ICONS = { summary: FileText, people: Waypoints, count: Hash, add: CirclePlus, ask: MessageSquareText }

function SuggestionIcon({ kind }: { kind: SuggestionKind }) {
  const Icon = SUGGESTION_ICONS[kind]
  return <Icon aria-hidden className="mt-px size-4 shrink-0 text-fg-faint transition-colors group-hover/suggest:text-ink-text" />
}

export function AiPanel({ workspaceId, selection, open, onClose, onAnswerEvidence, historical = false, withInspector = false }: {
  /** The record inspector is open too: Octopilot takes a smaller default share so the graph keeps half the space. */
  withInspector?: boolean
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
  const nodeTypes = useNodeTypes(workspaceId, { enabled: open })
  const [input, setInput] = useState("")
  const dictation = useDictation(input, setInput)
  const [model, setModel] = useChatModel()
  // Web search for the next message only (ADR-0028): off again once that message is answered.
  const [web, setWeb] = useState(false)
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
  const [savedWidths, setSavedWidths] = useState(readSavedWidths)
  const [containerWidth, setContainerWidth] = useState(0)
  const layoutWidthKey = withInspector ? withInspectorWidthKey : panelWidthKey
  // Default share of the workspace: 28% alone, 25% next to the inspector (the graph keeps about half).
  const availableWidth = containerWidth > 0
    ? Math.max(minWidth, Math.min(maxWidth, Math.floor(containerWidth * (withInspector ? 0.4 : 0.6)))) : maxWidth
  const defaultForLayout = containerWidth > 0
    ? Math.max(withInspector ? 300 : 320, Math.min(withInspector ? 460 : 520, Math.round(containerWidth * (withInspector ? 0.25 : 0.28))))
    : defaultWidth
  const width = Math.min(savedWidths[layoutWidthKey] ?? defaultForLayout, availableWidth)

  useEffect(() => {
    const container = panel.current?.parentElement
    if (!container || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setContainerWidth(entry.contentRect.width)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  // Other side panels (the graph inspector) match Octopilot's width.
  useEffect(() => {
    document.documentElement.style.setProperty("--octopilot-width", `${width}px`)
  }, [width])

  // Only a width the user chose is remembered, per layout.
  function resizePanel(nextWidth: number) {
    const chosen = Math.max(minWidth, Math.min(availableWidth, Math.round(nextWidth)))
    setSavedWidths((previous) => ({ ...previous, [layoutWidthKey]: chosen }))
    try {
      localStorage.setItem(layoutWidthKey, String(chosen))
    } catch {
      // The panel can still be resized for the current session.
    }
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
  const focusTypeId = focusNode.data?.[0]?.type.id
  const focusType = nodeTypes.data?.find((t) => t.id === focusTypeId)
  const focusIcon = focusType?.icon ?? undefined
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
  // Suggestions follow the selected record's built-in kind (event, milestone, opportunity, other); no extra AI call.
  const suggestions = chatExamples(sampleRecords.data?.pages[0]?.items ?? [], focus && focusName ? {
    name: focusName,
    kind: focusType?.is_event ? "event" : focusType?.is_milestone ? "milestone" : focusType?.key === OPPORTUNITY_TYPE_KEY ? "opportunity" : "record",
    hasEvents: focusType?.can_have_events,
  } : undefined, canDraft)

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
      previous.selection_id === focus && Boolean(previous.web) === web
      ? previous.request_id : undefined
    chat.mutate({
      request: message,
      request_id: retryId ?? crypto.randomUUID(),
      focus_node_id: focus,
      history_generation: generation,
      selection_id: focus,
      model,
      web,
    }, { onSuccess: () => setWeb(false) })
  }

  return (
    <aside ref={panel} id="octopus-ai" aria-labelledby="octopus-ai-title" hidden={!open}
      style={{ "--ai-panel-width": `${width}px` } as CSSProperties}
      className={cn("absolute inset-y-0 right-0 z-20 min-h-0 min-w-0 w-full max-w-96 shrink-0 flex-col border-l bg-card wrap-anywhere shadow-menu lg:relative lg:w-(--ai-panel-width) lg:max-w-none lg:shadow-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-2 motion-safe:duration-200",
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
      <header className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-3.5">
        <OctopusAiIcon className="size-[1.375rem] shrink-0" />
        <h2 id="octopus-ai-title" tabIndex={-1} className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight focus:outline-none">Octopilot</h2>
        {available && turns.length ? (
          <AlertDialog>
            <Tooltip>
              <TooltipTrigger asChild>
                <AlertDialogTrigger asChild>
                  <Button type="button" size="icon-sm" variant="ghost" aria-label="Clear chat" disabled={pending}
                    className="text-muted-foreground hover:text-foreground">
                    <SquarePen aria-hidden />
                  </Button>
                </AlertDialogTrigger>
              </TooltipTrigger>
              <TooltipContent>Clear chat</TooltipContent>
            </Tooltip>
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
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Close Octopilot" onClick={onClose}>
              <PanelRightClose aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Close <kbd className="ml-1 rounded-[4px] bg-background/15 px-1 font-sans text-[11px] leading-4">Esc</kbd></TooltipContent>
        </Tooltip>
      </header>
      {available && focus ? (
        <section aria-label="Octopilot context" className="shrink-0 border-b px-3 py-2">
          <div className="flex items-center gap-2.5 rounded-lg bg-ink-soft/70 py-1.5 pr-1.5 pl-2">
            <EntityGlyph color={focusType?.color} icon={focusIcon} appearance={focusType?.appearance} size={24} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-snug font-medium break-words text-foreground">{focusName ?? "Selected entity"}</p>
              <p className="text-[11.5px] leading-4 text-muted-foreground">{focusType ? `${focusType.label} · ` : ""}AI context</p>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-xs" variant="ghost" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Clear context"
                  disabled={pending} onClick={() => setClearedFor(selection)}>
                  <X aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Clear context</TooltipContent>
            </Tooltip>
          </div>
        </section>
      ) : available && selection ? (
        <div className="flex shrink-0 items-center gap-2 border-b px-3.5 py-2 text-xs text-muted-foreground">
          No record in context
          <button type="button" className="ml-auto rounded px-1 font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40" disabled={pending}
            onClick={() => setClearedFor(undefined)}>
            Use graph selection
          </button>
        </div>
      ) : null}
      {historical ? (
        <p className="flex shrink-0 items-center gap-1.5 border-b px-3.5 py-1.5 text-xs text-muted-foreground">
          <span className="rounded-[5px] bg-muted px-1.5 font-medium text-foreground/80">Live data</span>
          Octopilot answers from today’s graph, not the date shown. Changes it proposes apply to today’s graph.
        </p>
      ) : null}

      <div ref={messages} className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4">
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
          <p role="status" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">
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
          <div role="log" aria-label="Octopilot conversation" className="grid gap-6">
            {turns.map(({ id, message, result }) => (
              <div key={id} className="grid gap-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
                <p className="max-w-[88%] justify-self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink-soft px-3.5 py-2 text-sm leading-relaxed text-foreground">{message}</p>
                <div className="flex min-w-0 gap-2.5">
                <div data-ai-reply className="min-w-0 flex-1">
                  {result.kind === "answer" ? (
                    <AnswerCard workspaceId={workspaceId} answer={result.answer} webSources={result.web_sources ?? []} />
                  ) : result.kind === "draft" ? (
                    latestDraftTurns.get(result.draft.change_set_id) === id ? (
                      <DraftCard workspaceId={workspaceId} canApply={canDraft} draft={result.draft} message={result.message} webSources={result.web_sources ?? []}
                        onApplied={(proposal) => {
                          const citations = (proposal.application?.effects ?? []).flatMap(({ kind, id }) =>
                            kind === "task" || kind === "note" ? [] : [{ kind, id }],
                          )
                          if (followGraphRef.current && citations.length) onAnswerEvidence({ id: proposal.id, citations })
                        }} />
                    ) : result.message ? (
                      <p className="whitespace-pre-wrap text-sm leading-[1.6]">{withWebLinks(result.message, result.web_sources ?? [])}</p>
                    ) : null
                  ) : (
                    <p className="whitespace-pre-wrap text-sm leading-[1.6]">{withWebLinks(result.message, result.web_sources ?? [])}</p>
                  )}
                </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {available && history.isSuccess && turns.length === 0 ? (
          <div className="grid gap-5 pt-2">
            <div className="grid gap-1 px-1.5">
              <p className="text-[15px] font-semibold tracking-tight">What would you like to explore?</p>
              {canDraft ? <p className="text-[12px] text-muted-foreground">You review every change before it applies.</p> : null}
            </div>
            <ul aria-label="Suggestions" className="-mx-1 grid gap-0.5">
              {suggestions.map((example) => (
                <li key={example.prompt}>
                  <button type="button" disabled={pending} onClick={() => setInput(example.prompt)} title={example.prompt}
                    className="group/suggest flex w-full items-start gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[13px] leading-snug text-foreground transition-colors duration-120 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50">
                    <SuggestionIcon kind={example.kind} />
                    <span className="min-w-0 flex-1">{example.label}</span>
                    <ArrowUpRight aria-hidden className="mt-px size-3.5 shrink-0 text-fg-faint opacity-0 transition-opacity group-hover/suggest:opacity-100" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {available ? (
        <form onSubmit={submit} className="grid shrink-0 gap-2 px-3 pt-1 pb-3">
          {pending ? (
            <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
              <span aria-hidden className="flex gap-0.5">
                {[0, 1, 2].map((dot) => <span key={dot} className="size-1 rounded-full bg-ink-text motion-safe:animate-pulse" style={{ animationDelay: `${dot * 160}ms` }} />)}
              </span>
              Thinking…
            </p>
          ) : null}
          <div className="grid rounded-xl border border-input bg-card shadow-float transition-[border-color,box-shadow] duration-150 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15">
            <label className="grid text-sm font-medium">
              <span className="sr-only">Message</span>
              <Textarea value={input} placeholder={`Ask about your graph${canDraft ? " or tell me what to change" : ""}…`} onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
                rows={2} maxLength={2000} required disabled={pending}
                className="max-h-[30svh] min-h-14 resize-none overflow-y-auto border-0 bg-transparent px-3 pt-2.5 pb-1 font-normal leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent" />
            </label>
            {web ? (
              <p className="flex items-start gap-1.5 px-3 pb-1 text-xs text-muted-foreground">
                <Globe aria-hidden className="mt-0.5 size-3 shrink-0" />
                Web search is on for this message. What Octopilot searches for, including names, is sent to the search provider. Web facts are unverified.
              </p>
            ) : null}
            <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
            {canDraft ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground">
                    <Link to="/w/$workspaceId/import" params={{ workspaceId }} aria-label="Attach file to update the graph"><Paperclip aria-hidden className="size-4" /></Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Attach file to update the graph</TooltipContent>
              </Tooltip>
            ) : null}
            {dictation.supported ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-sm" variant={dictation.listening ? "default" : "ghost"}
                    className={cn(!dictation.listening && "text-muted-foreground hover:text-foreground", dictation.listening && "animate-pulse motion-reduce:animate-none")}
                    aria-label={dictation.listening ? "Stop dictating" : "Dictate"} aria-pressed={dictation.listening}
                    disabled={pending} onClick={dictation.toggle}>
                    <Mic aria-hidden className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-60">
                  {dictation.listening ? "Listening… click to stop" : "Dictate. Your browser's speech service (Google in Chrome) hears the audio."}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {provider === "anthropic" ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-sm" variant="ghost" aria-label="Search the web for this message"
                    aria-pressed={web} disabled={pending} onClick={() => setWeb(!web)}
                    className={cn(web ? "bg-ink-soft text-ink-text hover:bg-ink-soft hover:text-ink-text" : "text-muted-foreground hover:text-foreground")}>
                    <Globe aria-hidden className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-60">
                  {web ? "Web search is on for this message" : "Search the web for this message"}
                </TooltipContent>
              </Tooltip>
            ) : null}
              <span className="ml-auto" />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Follow answers on graph"
                  aria-pressed={followGraph && !historical} disabled={historical} onClick={toggleFollowGraph}
                  className={cn(followGraph && !historical ? "bg-ink-soft text-ink-text hover:bg-ink-soft hover:text-ink-text" : "text-muted-foreground hover:text-foreground")}>
                  <LocateFixed aria-hidden className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Follow answers on graph</TooltipContent>
            </Tooltip>
            {provider === "anthropic" ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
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
              <Button type="submit" size="icon-sm" aria-label="Send" disabled={!canSubmit} className="ml-1 rounded-lg disabled:bg-muted disabled:text-fg-faint disabled:opacity-100 disabled:shadow-none">
                <ArrowUp aria-hidden />
              </Button>
            </div>
          </div>
          {focusNode.error ? <p role="alert" className="px-1 text-xs text-destructive">The selected entity is unavailable.</p> : null}
          {dictation.error ? <p role="alert" className="px-1 text-xs text-destructive">{dictation.error}</p> : null}
          {chat.error ? <p role="alert" className="px-1 text-xs text-destructive">{requestError(chat.error)}</p> : null}
        </form>
      ) : null}
    </aside>
  )
}
