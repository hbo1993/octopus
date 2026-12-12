import { Plus, X } from "lucide-react"
import { useId, useState, type FormEvent } from "react"

import { errorMessage, isApiError } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useNodes } from "@/features/entities/api"

import { useSaveOpportunity, type OpportunityCreate, type OpportunityDetails } from "./api"
import { noteFields } from "./medpicc"

type Stakeholder = OpportunityDetails["champion"][number]
const ids = (people: Stakeholder[]) => people.map((person) => person.id)

function StakeholderPicker({ workspaceId, label, people, onChange }: {
  workspaceId: string
  label: string
  people: Stakeholder[]
  onChange: (people: Stakeholder[]) => void
}) {
  const id = useId()
  const [search, setSearch] = useState("")
  const q = search.trim()
  const matches = useNodes(workspaceId, { type: null, q, includeArchived: false, excludeOpportunities: true }, { enabled: q.length > 0 })
  const chosen = new Set(ids(people))
  const results = matches.data?.pages.flatMap((page) => page.items.filter((person) => !chosen.has(person.id))) ?? []
  return (
    <fieldset className="grid min-w-0 gap-2 rounded-xl border p-3">
      <legend className="px-1 text-sm font-semibold">{label}</legend>
      {people.length ? <ul className="flex flex-wrap gap-1.5">
        {people.map((person) => (
          <li key={person.id} className="flex max-w-full items-center gap-1 rounded-md bg-muted pl-2 text-sm">
            <span className="truncate">{person.display_name}</span>
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${person.display_name} from ${label}`}
              onClick={() => onChange(people.filter((item) => item.id !== person.id))}><X aria-hidden /></Button>
          </li>
        ))}
      </ul> : null}
      <Label htmlFor={id} className="sr-only">{`Search entities for ${label}`}</Label>
      <Input id={id} type="search" value={search} maxLength={200} placeholder="Search entities"
        disabled={people.length >= 100} onChange={(event) => setSearch(event.target.value)} />
      {q ? <div className="max-h-44 overflow-y-auto">
        {matches.isPending ? <p role="status" className="text-sm text-muted-foreground">Searching…</p> :
          matches.isError ? <Button type="button" size="sm" variant="outline" onClick={() => void matches.refetch()}>Retry search</Button> :
          <>
            {results.length ? results.map((person) => (
              <Button key={person.id} type="button" variant="ghost" size="sm"
                className="flex w-full min-w-0 justify-start" aria-label={`Add ${person.display_name} to ${label}`}
                onClick={() => { onChange([...people, person]); setSearch("") }}>
                <Plus aria-hidden /> <span className="truncate">{person.display_name}</span>
                <span className="truncate text-xs text-muted-foreground">{person.type.label}</span>
              </Button>
            )) : <p className="text-sm text-muted-foreground">No matching entities.</p>}
            {matches.hasNextPage ? <Button type="button" size="sm" variant="ghost" disabled={matches.isFetchingNextPage}
              onClick={() => void matches.fetchNextPage()}>More results</Button> : null}
          </>}
      </div> : null}
    </fieldset>
  )
}

export function OpportunityForm({ workspaceId, opportunity, onClose, onSaved }: {
  workspaceId: string
  opportunity?: OpportunityDetails
  onClose: () => void
  onSaved: (saved: OpportunityDetails) => void
}) {
  const nameId = useId()
  const startId = useId()
  const [startsOn, setStartsOn] = useState("")
  const save = useSaveOpportunity(workspaceId)
  const [baseline] = useState(opportunity)
  const [name, setName] = useState(opportunity?.display_name ?? "")
  const [notes, setNotes] = useState<OpportunityDetails["notes"]>(() => opportunity?.notes ?? {
    description: "", identify_pain: "", metrics: "", decision_criteria: "", decision_process: "", paper_process: "", competition: "",
  })
  const [champions, setChampions] = useState(opportunity?.champion ?? [])
  const [buyers, setBuyers] = useState(opportunity?.economic_buyer ?? [])
  const duplicate = !opportunity && isApiError(save.error) && save.error.code === "possible_duplicate"
  function submit(event: FormEvent<HTMLFormElement>, acknowledge = false) {
    event.preventDefault()
    if (!name.trim() || save.isPending) return
    const body: OpportunityCreate = {
      ...(startsOn ? { starts_on: startsOn } : {}),
      display_name: name.trim(), notes, champion: ids(champions), economic_buyer: ids(buyers), acknowledge_duplicates: acknowledge,
    }
    if (baseline) {
      const { display_name, notes, champion, economic_buyer } = body
      save.mutate({ id: baseline.id, body: {
        display_name, notes, champion, economic_buyer,
        expected_version: baseline.version,
        expected_node_version: baseline.node_version,
        previous_champion: ids(baseline.champion),
        previous_economic_buyer: ids(baseline.economic_buyer),
      } }, { onSuccess: onSaved })
    } else {
      save.mutate({ body }, { onSuccess: onSaved })
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !save.isPending) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{opportunity ? "Edit opportunity" : "New opportunity"}</DialogTitle>
          <DialogDescription>Capture MEDPICC details and assign stakeholders from the workspace.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(event) => submit(event, duplicate)}>
          <div className="grid gap-1.5">
            <Label htmlFor={nameId}>Opportunity name</Label>
            <Input id={nameId} value={name} maxLength={300} required
              onChange={(event) => { setName(event.target.value); if (duplicate) save.reset() }} />
          </div>
          {!opportunity ? <div className="grid gap-1.5">
            <Label htmlFor={startId}>Start date (optional)</Label>
            <Input id={startId} type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
          </div> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <StakeholderPicker workspaceId={workspaceId} label="Champions" people={champions} onChange={setChampions} />
            <StakeholderPicker workspaceId={workspaceId} label="Economic buyers" people={buyers} onChange={setBuyers} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {noteFields.map(([field, label]) => (
              <label key={field} className={`grid gap-1.5 text-sm font-medium ${field === "description" ? "sm:col-span-2" : ""}`}>
                {label}
                <Textarea rows={2} maxLength={6000} value={notes[field]}
                  onChange={(event) => setNotes({ ...notes, [field]: event.target.value })} />
              </label>
            ))}
          </div>
          {save.error ? <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!name.trim() || save.isPending}>
              {save.isPending ? "Saving…" : duplicate ? "Create anyway" : opportunity ? "Save changes" : "Create opportunity"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
