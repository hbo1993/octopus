import { Link } from "@tanstack/react-router"
import { useState, type FormEvent } from "react"
import { toast } from "sonner"

import { isApiError } from "@/api/problem"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useRelationshipTypes } from "@/features/ontology/api"
import { MutationAlert } from "@/features/ontology/MutationAlert"

import { conflictLink, relationshipErrorCopy, useUpdateRelationship, type NodeRelationship, type RelationshipPatch } from "./api"
import { ContextNodePicker, type ContextChoice } from "./ContextNodePicker"
import { draftOf, sameValidity, toValidity, validityProblem, type ValidityDraft } from "./validity"
import { ValidityField } from "./ValidityField"

function choiceOf(context: NodeRelationship["context"]): ContextChoice | null {
  return context ? { id: context.id, display_name: context.display_name, type: context.type, archived: context.archived } : null
}

/**
 * Edit relationship (G02 "correct"): fixes validity and context in place. Type and endpoints are fixed (retargeting is
 * delete plus create). Sends only the changed fields with If-Match; the server reruns the relationship rules.
 */
export function EditRelationshipDialog({
  workspaceId,
  relationship,
  subject,
  onClose,
  onReload,
}: {
  workspaceId: string
  relationship: NodeRelationship
  /** The entity the row is read from. */
  subject: { id: string; display_name: string }
  onClose: () => void
  /** Reload the list after a version conflict. */
  onReload?: () => void
}) {
  const relTypes = useRelationshipTypes(workspaceId)
  const update = useUpdateRelationship(workspaceId)
  const initialValidity = draftOf(relationship.validity)
  const initialContext = choiceOf(relationship.context)
  const [validity, setValidity] = useState<ValidityDraft>(initialValidity)
  const [context, setContext] = useState<ContextChoice | null>(initialContext)
  const [submitted, setSubmitted] = useState(false)
  const contextTypeIds = relTypes.data?.find((t) => t.id === relationship.relationship_type.id)?.context_types?.map((t) => t.id) ?? []

  const patch: RelationshipPatch = {
    ...(sameValidity(validity, initialValidity) ? {} : { validity: toValidity(validity) }),
    ...((context?.id ?? null) === (initialContext?.id ?? null) ? {} : { context_node_id: context?.id ?? null }),
  }
  const changed = Object.keys(patch).length > 0
  // The stored endpoints in API terms: an incoming row is read from its target.
  const sourceId = relationship.direction === "incoming" ? relationship.other.id : subject.id
  const targetId = relationship.direction === "incoming" ? subject.id : relationship.other.id
  const conflict = conflictLink(update.error, { fromId: subject.id, sourceId, targetId })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (!changed || update.isPending || validityProblem(validity)) return
    update.mutate(
      { relationship, patch, nodeIds: [subject.id, relationship.other.id] },
      {
        onSuccess: () => {
          toast.success("Relationship updated")
          onClose()
        },
      },
    )
  }
  const inline = relationshipErrorCopy(update.error)

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Edit relationship</DialogTitle>
            <DialogDescription>Correct its dates or context. To record that it stopped being true, end it instead.</DialogDescription>
          </DialogHeader>
          <p className="text-sm">
            {subject.display_name} {relationship.label} <strong className="font-semibold">{relationship.other.display_name}</strong>
          </p>
          <ValidityField
            label="Validity"
            value={validity}
            onChange={(next) => {
              setValidity(next)
              update.reset()
            }}
            error={submitted ? validityProblem(validity) : undefined}
          />
          {contextTypeIds.length > 0 || initialContext ? (
            <ContextNodePicker
              workspaceId={workspaceId}
              contextTypeIds={contextTypeIds}
              value={context}
              onChange={(next) => {
                setContext(next)
                update.reset()
              }}
            />
          ) : null}
          {inline && !isApiError(update.error, "unauthenticated") ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="flex flex-col gap-1">
                <span>{inline}</span>
                {conflict ? (
                  <Link
                    to="/w/$workspaceId/entities/$nodeId"
                    params={{ workspaceId, nodeId: conflict.nodeId }}
                    hash={conflict.hash}
                    className="w-fit underline"
                    onClick={onClose}
                  >
                    {conflict.label}
                  </Link>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : (
            <MutationAlert
              error={update.error}
              onReload={() => {
                update.reset()
                onReload?.()
                onClose()
              }}
            />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!changed || update.isPending}>
              {update.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
