import { useId, useState, type FormEvent } from "react"

import type { BenchNodeType } from "../../bench/types"
import type { RelationshipType } from "@/api/types"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { Choice } from "@/features/relationships/relationshipChoices"
import type { CanvasNode } from "@/graph/types"

import { benchChoices, possibleDuplicate } from "./benchOntology"

/**
 * Bench-local dialogs for the prototype tasks (UI_DESIGN §3b): the endpoint-filtered connect type
 * picker, inline node creation with an optional "connect to selection" step, and path finding between
 * two named nodes. They change only the bench's in-memory synthetic elements.
 */

const choiceKey = (c: Choice) => `${c.typeKey}:${c.direction}`

function Sentence({ sentence }: { sentence: Choice["sentence"] }) {
  return (
    <span dir="auto">
      {sentence.subject} <strong className="font-semibold">{sentence.verb}</strong> {sentence.object}
    </span>
  )
}

function ChoiceList({ choices, chosen, onChoose, legend }: { choices: Choice[]; chosen: string | null; onChoose(key: string): void; legend: string }) {
  const groupId = useId()
  return (
    <fieldset className="flex flex-col gap-2">
      <legend id={groupId} className="mb-1 text-sm font-medium">
        {legend}
      </legend>
      <div role="radiogroup" aria-labelledby={groupId} className="flex flex-col gap-1.5">
        {choices.map((c) => {
          const key = choiceKey(c)
          return (
            <label key={key} className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent">
              <input type="radio" name={groupId} checked={chosen === key} onChange={() => onChoose(key)} />
              <Sentence sentence={c.sentence} />
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/** Type picker after a drag-to-connect drop: only types whose endpoints accept both nodes, both directions. */
export function ConnectPickerDialog({
  request,
  types,
  onConfirm,
  onCancel,
}: {
  request: { from: CanvasNode; to: CanvasNode } | null
  types: RelationshipType[]
  onConfirm(choice: Choice): void
  onCancel(): void
}) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="sm:max-w-lg">{request ? <ConnectPickerForm key={`${request.from.id}>${request.to.id}`} {...request} types={types} onConfirm={onConfirm} onCancel={onCancel} /> : null}</DialogContent>
    </Dialog>
  )
}

function ConnectPickerForm({ from, to, types, onConfirm, onCancel }: { from: CanvasNode; to: CanvasNode; types: RelationshipType[]; onConfirm(c: Choice): void; onCancel(): void }) {
  const choices = benchChoices(from, to, types)
  const [chosen, setChosen] = useState<string | null>(choices.length === 1 ? choiceKey(choices[0]) : null)
  const selected = choices.find((c) => choiceKey(c) === chosen)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (selected) onConfirm(selected)
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Connect</DialogTitle>
        <DialogDescription>
          <span dir="auto">{from.label}</span> → <span dir="auto">{to.label}</span>
        </DialogDescription>
      </DialogHeader>
      {choices.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          No relationship type connects these two node types.
        </p>
      ) : (
        <ChoiceList choices={choices} chosen={chosen} onChoose={setChosen} legend="How are they related?" />
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!selected}>
          Connect
        </Button>
      </DialogFooter>
    </form>
  )
}

export interface NewNodeRequest {
  typeKey: string
  name: string
  /** Relationship to the selected node, if the "connect to selection" step was used. */
  choice?: Choice
}

/** Inline creation (`N` / "New node…"): type, name, optional connection to the selected node. */
export function NewNodeDialog({
  open,
  newId,
  nodeTypes,
  nodes,
  selected,
  types,
  onCreate,
  onCancel,
}: {
  open: boolean
  newId: string
  nodeTypes: BenchNodeType[]
  nodes: CanvasNode[]
  selected?: CanvasNode
  types: RelationshipType[]
  onCreate(request: NewNodeRequest): void
  onCancel(): void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-lg">
        {open ? <NewNodeForm newId={newId} nodeTypes={nodeTypes} nodes={nodes} selected={selected} types={types} onCreate={onCreate} onCancel={onCancel} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function NewNodeForm({
  newId,
  nodeTypes,
  nodes,
  selected,
  types,
  onCreate,
  onCancel,
}: {
  newId: string
  nodeTypes: BenchNodeType[]
  nodes: CanvasNode[]
  selected?: CanvasNode
  types: RelationshipType[]
  onCreate(request: NewNodeRequest): void
  onCancel(): void
}) {
  const ids = { type: useId(), name: useId(), connect: useId() }
  const creatable = nodeTypes.filter((t) => !t.association)
  const [typeKey, setTypeKey] = useState(creatable[0]?.key ?? "")
  const [name, setName] = useState("")
  const [connect, setConnect] = useState(Boolean(selected))
  const [chosen, setChosen] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const choices = selected && connect ? benchChoices({ id: newId, typeKey, label: name.trim() || "New node" }, selected, types) : []
  const choice = choices.find((c) => choiceKey(c) === chosen)
  const duplicate = possibleDuplicate(nodes, name)
  const needsChoice = connect && choices.length > 0 && !choice
  const blocked = !name.trim() || !typeKey || needsChoice

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (blocked || (duplicate && !acknowledged)) return
    onCreate({ typeKey, name: name.trim(), ...(choice ? { choice } : {}) })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>New node</DialogTitle>
        <DialogDescription>Synthetic bench node; it is placed next to its neighbour without moving anything else.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.type}>Type</Label>
        <select
          id={ids.type}
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={typeKey}
          onChange={(e) => {
            setTypeKey(e.target.value)
            setChosen(null)
          }}
        >
          {creatable.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.name}>Name</Label>
        <Input
          id={ids.name}
          dir="auto"
          autoComplete="off"
          value={name}
          autoFocus
          onChange={(e) => {
            setName(e.target.value)
            setAcknowledged(false)
          }}
        />
        {duplicate ? (
          <Alert role="status">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span>
                A node named <strong dir="auto">{duplicate.label}</strong> already exists.
              </span>
              <Button type="button" size="sm" variant="outline" disabled={blocked} onClick={() => setAcknowledged(true)}>
                {acknowledged ? "Will create anyway" : "Create anyway"}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
      {selected ? (
        <label htmlFor={ids.connect} className="flex items-center gap-2 text-sm">
          <input id={ids.connect} type="checkbox" checked={connect} onChange={(e) => setConnect(e.target.checked)} />
          <span>
            Connect to the selection: <strong dir="auto">{selected.label}</strong>
          </span>
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">Select a node first to connect the new node to it.</p>
      )}
      {selected && connect ? (
        choices.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            No relationship type connects this type and {selected.label}; the node will be created unconnected.
          </p>
        ) : (
          <ChoiceList choices={choices} chosen={chosen} onChoose={setChosen} legend="How are they related?" />
        )
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={blocked || (Boolean(duplicate) && !acknowledged)}>
          Create
        </Button>
      </DialogFooter>
    </form>
  )
}

/** Path view (`P` / "Path…"): pick two nodes by name; the shortest rendered path is highlighted. */
export function PathDialog({
  open,
  nodes,
  initial,
  onFind,
  onCancel,
}: {
  open: boolean
  nodes: CanvasNode[]
  initial: [string, string]
  onFind(fromId: string, toId: string): string | null
  onCancel(): void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-lg">{open ? <PathForm nodes={nodes} initial={initial} onFind={onFind} onCancel={onCancel} /> : null}</DialogContent>
    </Dialog>
  )
}

function PathForm({ nodes, initial, onFind, onCancel }: { nodes: CanvasNode[]; initial: [string, string]; onFind(a: string, b: string): string | null; onCancel(): void }) {
  const ids = { from: useId(), to: useId(), list: useId() }
  const [from, setFrom] = useState(initial[0])
  const [to, setTo] = useState(initial[1])
  const [error, setError] = useState<string | null>(null)
  const resolve = (label: string) => {
    const wanted = label.trim().toLocaleLowerCase()
    return nodes.find((n) => n.label.toLocaleLowerCase() === wanted)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const a = resolve(from)
    const b = resolve(to)
    if (!a || !b) {
      setError(`No node named “${!a ? from : to}” is in view.`)
      return
    }
    setError(onFind(a.id, b.id))
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Find path</DialogTitle>
        <DialogDescription>Shortest path between two nodes in view; everything else dims to 25%.</DialogDescription>
      </DialogHeader>
      <datalist id={ids.list}>
        {nodes.map((n) => (
          <option key={n.id} value={n.label} />
        ))}
      </datalist>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.from}>From</Label>
        <Input id={ids.from} dir="auto" list={ids.list} autoComplete="off" autoFocus value={from} onChange={(e) => setFrom(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.to}>To</Label>
        <Input id={ids.to} dir="auto" list={ids.list} autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Highlight path</Button>
      </DialogFooter>
    </form>
  )
}
