import { Link } from "@tanstack/react-router"
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { errorMessage, isApiError } from "@/api/problem"
import type { NodeSummary } from "@/api/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useNodes } from "@/features/entities/api"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"

import { conflictLink, relationshipErrorCopy, useCreateRelationship, type Relationship } from "./api"
import { ContextNodePicker, type ContextChoice } from "./ContextNodePicker"
import { relationshipChoices, type Choice } from "./relationshipChoices"
import { TypeChip } from "./TypeChip"
import { draftOf, sameValidity, todayIso, toValidity, validityProblem, type ValidityDraft } from "./validity"
import { ValidityField } from "./ValidityField"

const SEARCH_DEBOUNCE_MS = 250

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

export function Sentence({ sentence }: { sentence: Choice["sentence"] }) {
  return (
    <span>
      {sentence.subject} <strong className="font-semibold">{sentence.verb}</strong> {sentence.object}
    </span>
  )
}

/** The fields the dialog needs from either endpoint (a NodeSummary or a graph node both fit). */
export interface ConnectEndpoint {
  id: string
  display_name: string
  type: Pick<NodeSummary["type"], "id" | "label">
  /** An event's date: a new link to or from it starts on that day. */
  starts_on?: string | null
}

export function ConnectDialog({
  workspaceId,
  from,
  to,
  open,
  onOpenChange,
  onCreated,
}: {
  workspaceId: string
  from: ConnectEndpoint
  /** Optional preset target; skips the search step. */
  to?: ConnectEndpoint
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called with the recorded relationship (e.g. the graph adds the edge in place). */
  onCreated?: (relationship: Relationship) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <ConnectForm workspaceId={workspaceId} from={from} preset={to ?? null} close={() => onOpenChange(false)} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  )
}

function ConnectForm({
  workspaceId,
  from,
  preset,
  close,
  onCreated,
}: {
  workspaceId: string
  from: ConnectEndpoint
  preset: ConnectEndpoint | null
  close: () => void
  onCreated?: (relationship: Relationship) => void
}) {
  const relTypes = useRelationshipTypes(workspaceId)
  const nodeTypes = useNodeTypes(workspaceId, { includeArchived: true })
  const create = useCreateRelationship(workspaceId)
  const [search, setSearch] = useState("")
  const [target, setTarget] = useState<ConnectEndpoint | null>(preset)
  const [chosen, setChosen] = useState<string | null>(null)
  /** Defaults to Unknown → Open-ended: it holds now, the start is not known. */
  const [validity, setValidity] = useState<ValidityDraft>(() => draftOf(null))
  const [context, setContext] = useState<ContextChoice | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const results = useNodes(workspaceId, { type: null, q, includeArchived: false }, { enabled: !preset && !target && q.trim().length > 0 })
  const searchId = useId()
  const groupId = useId()

  const colorOf = (typeId: string) => nodeTypes.data?.find((t) => t.id === typeId)?.color ?? null
  const choices = useMemo(
    () =>
      target
        ? relationshipChoices(
            { nodeTypeId: from.type.id, id: from.id, name: from.display_name },
            { nodeTypeId: target.type.id, id: target.id, name: target.display_name },
            relTypes.data ?? [],
          )
        : [],
    [from, target, relTypes.data],
  )
  const choiceKey = (c: Choice) => `${c.typeKey}:${c.direction}`
  const selected = choices.find((c) => choiceKey(c) === chosen) ?? null
  // Only types that list context types take a context node (the server rejects others: `context_not_allowed`).
  const contextTypeIds = (selected && relTypes.data?.find((t) => t.key === selected.typeKey)?.context_types?.map((t) => t.id)) || []
  const contextAllowed = contextTypeIds.length > 0
  // A link to or from an event starts on the event's date (the source's when both are events),
  // as the server does when no validity is sent. Future events keep an unknown start.
  const isEvent = (e: ConnectEndpoint | null) => !!e && !!nodeTypes.data?.find((t) => t.id === e.type.id)?.is_event && !!e.starts_on
  const ends = selected && target ? (selected.sourceId === from.id ? [from, target] : [target, from]) : []
  const eventDay = ends.find(isEvent)?.starts_on ?? null
  const prefillDay = eventDay && eventDay <= todayIso() ? eventDay : null
  const prefilled = useRef<ValidityDraft | null>(null)
  useEffect(() => {
    setValidity((current) => {
      const untouched = sameValidity(current, draftOf(null)) || (prefilled.current !== null && sameValidity(current, prefilled.current))
      if (!untouched) return current
      prefilled.current = prefillDay ? { from: { date: prefillDay, precision: "day" }, to: { status: "open" } } : null
      return prefilled.current ?? draftOf(null)
    })
  }, [prefillDay])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (!selected || create.isPending || validityProblem(validity)) return
    create.mutate(
      {
        relationship_type_key: selected.typeKey,
        source_id: selected.sourceId,
        target_id: selected.targetId,
        // Omitted = the server's default (unknown start, open end); only a changed validity is sent.
        ...(sameValidity(validity, draftOf(null)) ? {} : { validity: toValidity(validity) }),
        ...(contextAllowed && context ? { context_node_id: context.id } : {}),
      },
      {
        onSuccess: (relationship) => {
          toast.success("Relationship recorded")
          onCreated?.(relationship)
          close()
        },
      },
    )
  }

  const error = create.error
  const inline = relationshipErrorCopy(error)
  const conflict = selected ? conflictLink(error, { fromId: from.id, sourceId: selected.sourceId, targetId: selected.targetId }) : null
  const loading = relTypes.isPending
  // The from-node is only a valid target when some active type allows a self-loop for its type.
  const selfAllowed = relationshipChoices({ nodeTypeId: from.type.id, id: from.id }, { nodeTypeId: from.type.id, id: from.id }, relTypes.data ?? []).length > 0
  const items = (results.data?.pages.flatMap((p) => p.items) ?? []).filter((n) => n.id !== from.id || selfAllowed)

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>Connect {from.display_name}</DialogTitle>
        <DialogDescription>Record how this entity relates to another one. You choose the meaning and direction.</DialogDescription>
      </DialogHeader>

      {relTypes.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col gap-2">
            <span>{errorMessage(relTypes.error)}</span>
            <span>
              <Button type="button" size="sm" variant="outline" onClick={() => void relTypes.refetch()}>
                Try again
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {preset ? (
        <p className="text-sm">
          Connecting to <strong className="font-semibold">{preset.display_name}</strong>
        </p>
      ) : target ? (
        <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="flex min-w-0 items-center gap-2">
            <TypeChip label={target.type.label} color={colorOf(target.type.id)} />
            <span className="truncate font-medium">{target.display_name}</span>
            <span className="text-muted-foreground">{target.type.label}</span>
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setTarget(null)
              setChosen(null)
              create.reset()
            }}
          >
            Change
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={searchId}>Connect to</Label>
          <Input
            id={searchId}
            type="search"
            autoComplete="off"
            placeholder="Search entities by name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {q.trim() ? (
            results.isError ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage(results.error)}
              </p>
            ) : results.isPending ? (
              <p role="status" className="text-xs text-muted-foreground">
                Searching…
              </p>
            ) : items.length === 0 ? (
              <p role="status" className="text-xs text-muted-foreground">
                No entities match “{q.trim()}”.
              </p>
            ) : (
              <ul aria-label="Search results" className="max-h-48 divide-y overflow-y-auto rounded-md border">
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => {
                        setTarget(n)
                        setChosen(null)
                      }}
                    >
                      <TypeChip label={n.type.label} color={colorOf(n.type.id)} />
                      <span className="truncate font-medium">{n.display_name}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{n.type.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>
      )}

      {target && !loading ? (
        choices.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            No relationship type connects {from.type.label} and {target.type.label}. An administrator can add one under Relationship types.
          </p>
        ) : (
          <fieldset className="flex flex-col gap-2">
            <legend id={groupId} className="mb-1 text-sm font-medium">
              How are they related?
            </legend>
            <div role="radiogroup" aria-labelledby={groupId} className="flex flex-col gap-1.5">
              {choices.map((c) => {
                const key = choiceKey(c)
                return (
                  <label
                    key={key}
                    className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent"
                  >
                    <input
                      type="radio"
                      name={groupId}
                      checked={chosen === key}
                      onChange={() => {
                        if (selected?.typeKey !== c.typeKey) setContext(null)
                        setChosen(key)
                        create.reset()
                      }}
                    />
                    <Sentence sentence={c.sentence} />
                  </label>
                )
              })}
            </div>
          </fieldset>
        )
      ) : null}

      {contextAllowed ? (
        <ContextNodePicker
          workspaceId={workspaceId}
          contextTypeIds={contextTypeIds}
          value={context}
          onChange={(next) => {
            setContext(next)
            create.reset()
          }}
        />
      ) : null}

      {target && choices.length > 0 ? (
        <ValidityField
          label="Validity"
          value={validity}
          onChange={(next) => {
            setValidity(next)
            create.reset()
          }}
          error={submitted ? validityProblem(validity) : undefined}
          hint="Time travel uses the creation time when the start date is unknown or open."
        />
      ) : null}

      {error && !isApiError(error, "unauthenticated") ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col gap-1">
            <span>{inline ?? errorMessage(error)}</span>
            {conflict ? (
              <Link
                to="/w/$workspaceId/entities/$nodeId"
                params={{ workspaceId, nodeId: conflict.nodeId }}
                hash={conflict.hash}
                className="w-fit underline"
                onClick={() => {
                  close()
                  setTimeout(() => document.getElementById(conflict.hash)?.scrollIntoView?.({ block: "center" }), 100)
                }}
              >
                {conflict.label}
              </Link>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={!selected || create.isPending}>
          {create.isPending ? "Connecting…" : "Connect"}
        </Button>
      </DialogFooter>
    </form>
  )
}
