import { useQueryClient } from "@tanstack/react-query"
import { useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import type { NodeType } from "@/api/types"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import { ontologyKeys, useCreateNodeType, useUpdateNodeType } from "./api"
import { KEY_PATTERN, deriveKey } from "./datatypes"
import { MutationAlert } from "./MutationAlert"

const NODE_TYPE_COLORS = [
  { value: "#3b82f6", name: "Blue" },
  { value: "#10b981", name: "Green" },
  { value: "#f59e0b", name: "Amber" },
  { value: "#ef4444", name: "Red" },
  { value: "#8b5cf6", name: "Violet" },
  { value: "#ec4899", name: "Pink" },
  { value: "#14b8a6", name: "Teal" },
  { value: "#64748b", name: "Slate" },
]
const LABEL_MAX = 120
const DESCRIPTION_MAX = 2000

export function NodeTypeDialog({
  workspaceId,
  nodeType,
  open,
  onOpenChange,
}: {
  workspaceId: string
  /** Present = edit mode (key is immutable). */
  nodeType?: NodeType
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Form state lives inside the content so it resets whenever the dialog closes. */}
        <NodeTypeForm workspaceId={workspaceId} nodeType={nodeType} close={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function NodeTypeForm({
  workspaceId,
  nodeType,
  close,
}: {
  workspaceId: string
  nodeType?: NodeType
  close: () => void
}) {
  const editing = nodeType !== undefined
  const queryClient = useQueryClient()
  const create = useCreateNodeType(workspaceId)
  const update = useUpdateNodeType(workspaceId)
  const mutation = editing ? update : create
  const [label, setLabel] = useState(nodeType?.label ?? "")
  const [description, setDescription] = useState(nodeType?.description ?? "")
  const [color, setColor] = useState<string | null>(nodeType?.color ?? null)
  const [customKey, setCustomKey] = useState<string | null>(null)
  const [errors, setErrors] = useState<{ label?: string; key?: string }>({})
  const ids = { label: useId(), labelError: useId(), key: useId(), keyHint: useId(), keyError: useId(), description: useId() }

  const derived = deriveKey(label)
  const key = customKey ?? derived

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = label.trim()
    const next: typeof errors = {}
    if (!trimmed) next.label = "A label is required."
    else if (trimmed.length > LABEL_MAX) next.label = `Use at most ${LABEL_MAX} characters.`
    if (!editing && customKey !== null && !KEY_PATTERN.test(customKey))
      next.key = "Start with a lowercase letter; use only a-z, 0-9 and _ (max 63)."
    setErrors(next)
    if (next.label || next.key) {
      document.getElementById(next.label ? ids.label : ids.key)?.focus()
      return
    }
    const done = (saved: NodeType) => {
      toast.success(editing ? `Saved ${saved.label}` : `Created ${saved.label}`)
      close()
    }
    if (nodeType) {
      update.mutate(
        { nodeType, body: { label: trimmed, description: description.trim() || null, color } },
        { onSuccess: done },
      )
    } else {
      create.mutate(
        {
          label: trimmed,
          ...(customKey !== null ? { key: customKey } : {}),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(color ? { color } : {}),
        },
        { onSuccess: done },
      )
    }
  }

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ontologyKeys.nodeTypes(workspaceId) })
    close()
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${nodeType.label}` : "New node type"}</DialogTitle>
        <DialogDescription>
          Node types describe the kinds of things in this workspace. Names and fields are yours to define.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.label}>Label</Label>
        <Input
          id={ids.label}
          value={label}
          maxLength={LABEL_MAX + 20}
          onChange={(e) => setLabel(e.target.value)}
          aria-required
          aria-invalid={errors.label ? true : undefined}
          aria-describedby={errors.label ? ids.labelError : undefined}
        />
        {errors.label ? (
          <p id={ids.labelError} className="text-xs text-destructive">
            {errors.label}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        {editing ? (
          <span className="text-sm font-medium leading-none">Key</span>
        ) : (
          <Label htmlFor={ids.key}>Key</Label>
        )}
        {editing ? (
          <p id={ids.key} className="font-mono text-sm">
            {nodeType.key}
          </p>
        ) : (
          <Input
            id={ids.key}
            value={key}
            className="font-mono"
            onChange={(e) => setCustomKey(e.target.value)}
            aria-invalid={errors.key ? true : undefined}
            aria-describedby={[ids.keyHint, errors.key ? ids.keyError : null].filter(Boolean).join(" ")}
          />
        )}
        <p id={ids.keyHint} className="text-xs text-muted-foreground">
          {editing
            ? "The key is permanent."
            : "Derived from the label. It can't be changed later. The server makes it unique if it is already taken."}
        </p>
        {errors.key ? (
          <p id={ids.keyError} className="text-xs text-destructive">
            {errors.key}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.description}>Description (optional)</Label>
        <Textarea
          id={ids.description}
          rows={2}
          maxLength={DESCRIPTION_MAX}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Color</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Color">
          {NODE_TYPE_COLORS.map((c, i) => {
            const checked = color === c.value
            // Roving tabindex: the checked swatch (or the first when none) is the tab stop.
            const tabStop = color === null ? i === 0 : checked
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={c.name}
                tabIndex={tabStop ? 0 : -1}
                onClick={() => setColor(checked ? null : c.value)}
                onKeyDown={(e) => {
                  const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0
                  if (!delta) return
                  e.preventDefault()
                  const next = (i + delta + NODE_TYPE_COLORS.length) % NODE_TYPE_COLORS.length
                  setColor(NODE_TYPE_COLORS[next].value)
                  ;(e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus()
                }}
                className={cn(
                  "size-6 rounded-full border border-black/10 outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring",
                  checked && "ring-2 ring-ring ring-offset-2 ring-offset-background",
                )}
                style={{ backgroundColor: c.value }}
              />
            )
          })}
        </div>
      </fieldset>

      <MutationAlert error={mutation.error} onReload={reload} />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending ? "Saving…" : editing ? "Save changes" : "Create node type"}
        </Button>
      </DialogFooter>
    </form>
  )
}
