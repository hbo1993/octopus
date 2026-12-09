import { useEffect, useId, useState } from "react"

import { errorMessage } from "@/api/problem"
import type { EndpointType, NodeType, ParticipantDef } from "@/api/types"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useNodeTypes, useRelationshipTypes } from "@/features/ontology/api"
import { TypeChip } from "@/features/relationships/TypeChip"

import { useNodes } from "./api"
import type { ParticipantChoice, ParticipantValue } from "./participants"

const SEARCH_DEBOUNCE_MS = 250

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

/**
 * One picker per participant role of an association type (plan M1.4 decision 10). Each searches active entities of the
 * role's allowed target types (its relationship type's targets; any type when unrestricted). The server re-validates
 * every participant through the relationship rules; `errors` holds its messages by role key.
 */
export function ParticipantsField({
  workspaceId,
  nodeType,
  value,
  onChange,
  errors,
}: {
  workspaceId: string
  nodeType: NodeType
  value: ParticipantValue
  onChange: (next: ParticipantValue) => void
  errors: Record<string, string>
}) {
  const relationshipTypes = useRelationshipTypes(workspaceId, { includeArchived: true })
  const uid = useId()
  if (nodeType.participants.length === 0) return null
  return (
    <fieldset role="group" aria-labelledby={`${uid}-legend`} aria-describedby={`${uid}-hint`} className="flex flex-col gap-3">
      <legend id={`${uid}-legend`} className="mb-1 text-sm font-medium">
        Participants
      </legend>
      <p id={`${uid}-hint`} className="text-xs text-muted-foreground">
        Each one is linked to the new {nodeType.label}. Leave a role empty to add it later; required roles show as missing.
      </p>
      {relationshipTypes.isPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          Loading…
        </p>
      ) : (
        nodeType.participants.map((role) => {
          const rt = relationshipTypes.data?.find((t) => t.id === role.relationship_type.id)
          return (
            <RolePicker
              key={role.id}
              workspaceId={workspaceId}
              role={role}
              targets={rt ? rt.target_types : null}
              value={value[role.role_key] ?? null}
              onChange={(next) => onChange({ ...value, [role.role_key]: next })}
              error={errors[role.role_key]}
            />
          )
        })
      )}
    </fieldset>
  )
}

function RolePicker({
  workspaceId,
  role,
  targets,
  value,
  onChange,
  error,
}: {
  workspaceId: string
  role: ParticipantDef
  /** Allowed target types; null = any type. */
  targets: EndpointType[] | null
  value: ParticipantChoice | null
  onChange: (next: ParticipantChoice | null) => void
  error?: string
}) {
  const nodeTypes = useNodeTypes(workspaceId)
  const [typeId, setTypeId] = useState<string | null>(null)
  const current = targets ? (targets.find((t) => t.id === typeId) ?? targets[0] ?? null) : null
  const [search, setSearch] = useState("")
  const q = useDebounced(search, SEARCH_DEBOUNCE_MS)
  const results = useNodes(workspaceId, { type: current?.key ?? null, q, includeArchived: false }, { enabled: !value && q.trim().length > 0 })
  const uid = useId()
  const errorId = `${uid}-error`
  const items = results.data?.pages.flatMap((p) => p.items) ?? []
  const colorOf = (id: string) => nodeTypes.data?.find((t) => t.id === id)?.color ?? null
  const scope = current?.label ?? "matching"

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm">
        <span className="font-medium">{role.label}</span>
        {role.required ? <span className="text-muted-foreground"> · required</span> : null}
      </span>
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span className="flex min-w-0 items-center gap-2">
            <TypeChip label={value.type.label} color={colorOf(value.type.id)} />
            <span className="truncate font-medium">{value.display_name}</span>
          </span>
          <Button type="button" size="sm" variant="ghost" aria-label={`Clear ${role.label} ${value.display_name}`} onClick={() => onChange(null)}>
            Clear
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {targets && targets.length > 1 ? (
              <select
                aria-label={`${role.label} type`}
                className="h-9 rounded-md border bg-background px-2 text-sm"
                value={current?.id ?? ""}
                onChange={(e) => {
                  setTypeId(e.target.value)
                  setSearch("")
                }}
              >
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            ) : null}
            <Input
              type="search"
              aria-label={`Search ${current ? `${current.label} entities` : "entities"} for ${role.label}`}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoComplete="off"
              className="min-w-0 flex-1"
              placeholder={current ? `Search ${current.label} entities` : "Search entities"}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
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
                No {scope} entities match “{q.trim()}”.
              </p>
            ) : (
              <ul aria-label={`${role.label} search results`} className="max-h-40 divide-y overflow-y-auto rounded-md border">
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => {
                        onChange({ id: n.id, display_name: n.display_name, type: { id: n.type.id, label: n.type.label }, distribution: n.distribution })
                        setSearch("")
                      }}
                    >
                      <TypeChip label={n.type.label} color={colorOf(n.type.id)} />
                      <span className="truncate font-medium">{n.display_name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </>
      )}
      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}
