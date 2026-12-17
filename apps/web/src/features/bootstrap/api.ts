import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { api, unwrap } from "@/api/client"
import type { components } from "@/api/schema"
import { workspaceKeys } from "@/features/workspaces/api"

export type ImportRun = components["schemas"]["BootstrapRunOut"]
export type ImportSummary = components["schemas"]["BootstrapRunSummary"]
export type SchemaProposal = components["schemas"]["SchemaProposal"]
export type NodeTypeProposal = components["schemas"]["NodeTypeProposal"]
export type PropertyProposal = components["schemas"]["PropertyProposal"]
export type RelationshipTypeProposal = components["schemas"]["RelationshipTypeProposal"]
export type GroupProposal = components["schemas"]["GroupProposal"]
export type ImportQuestion = components["schemas"]["BootstrapQuestionOut"]

type Span = components["schemas"]["Span"]
export type ProposalProperty = PropertyProposal & { options: string[]; examples: string[] }
export type ProposalNode = Omit<NodeTypeProposal, "properties" | "evidence"> & { properties: ProposalProperty[]; evidence: Span[] }
export type ProposalRelationship = RelationshipTypeProposal & { source_refs: string[]; target_refs: string[]; evidence: Span[] }
export type ProposalGroup = GroupProposal & { evidence: Span[] }
export interface Proposal {
  node_types: ProposalNode[]
  relationship_types: ProposalRelationship[]
  groups: ProposalGroup[]
  notes: string[]
}

/** Fill the defaults the server always sends, so the review form can edit plain arrays. */
export function normalizeProposal(proposal: SchemaProposal): Proposal {
  return {
    node_types: (proposal.node_types ?? []).map((node) => ({
      ...node,
      evidence: node.evidence ?? [],
      properties: (node.properties ?? []).map((prop) => ({ ...prop, options: prop.options ?? [], examples: prop.examples ?? [] })),
    })),
    relationship_types: (proposal.relationship_types ?? []).map((rel) => ({
      ...rel, source_refs: rel.source_refs ?? [], target_refs: rel.target_refs ?? [], evidence: rel.evidence ?? [],
    })),
    groups: (proposal.groups ?? []).map((group) => ({ ...group, evidence: group.evidence ?? [] })),
    notes: proposal.notes ?? [],
  }
}

export const IMPORT_FORMATS = ".txt,.md,.csv,.tsv,.xlsx,.docx,.pptx,.pdf"
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024
export const datatypes = {
  short_text: "Short text",
  long_text: "Long text",
  number: "Number",
  percentage: "Percentage",
  money: "Money",
  boolean: "Yes or no",
  date: "Date",
  single_select: "Single choice",
  multi_select: "Multiple choice",
  url: "Link",
} as const

const collection = "/api/v1/workspaces/{workspace_id}/bootstrap"
const one = "/api/v1/workspaces/{workspace_id}/bootstrap/{run_id}"
export const importKeys = {
  all: (workspaceId: string) => [...workspaceKeys.all(workspaceId), "imports"] as const,
  run: (workspaceId: string, runId: string) => [...workspaceKeys.all(workspaceId), "imports", runId] as const,
}

export function useImports(workspaceId: string) {
  return useQuery({
    queryKey: importKeys.all(workspaceId),
    queryFn: () => unwrap(api.GET(collection, { params: { path: { workspace_id: workspaceId } } })),
  })
}

export function useImport(workspaceId: string, runId: string | undefined) {
  return useQuery({
    queryKey: importKeys.run(workspaceId, runId ?? ""),
    enabled: Boolean(runId),
    queryFn: () => unwrap(api.GET(one, { params: { path: { workspace_id: workspaceId, run_id: runId ?? "" } } })),
  })
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("The file could not be read."))
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.slice(result.indexOf(",") + 1))
    }
    reader.readAsDataURL(file)
  })
}

/** Keep the cached run in step with every response so the next request sends its version. */
function useRunUpdate(workspaceId: string) {
  const client = useQueryClient()
  return (run: ImportRun) => {
    client.setQueryData(importKeys.run(workspaceId, run.id), run)
    void client.invalidateQueries({ queryKey: importKeys.all(workspaceId), exact: true })
  }
}

export function useStartImport(workspaceId: string) {
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: async ({ file, useClaude, instructions = "" }: { file: File; useClaude: boolean; instructions?: string }) =>
      unwrap(api.POST(collection, {
        params: { path: { workspace_id: workspaceId } },
        body: {
          request_id: crypto.randomUUID(),
          filename: file.name,
          content_base64: await readBase64(file),
          use_claude: useClaude,
          instructions: useClaude ? instructions.trim() : "",
        },
      })),
    onSuccess: update,
  })
}

export function useAdvanceImport(workspaceId: string) {
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: (run: ImportRun) =>
      unwrap(api.POST(`${one}/advance`, {
        params: { path: { workspace_id: workspaceId, run_id: run.id } },
        body: { version: run.version },
      })),
    onSuccess: update,
  })
}

export function useSaveProposal(workspaceId: string) {
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: ({ run, proposal }: { run: ImportRun; proposal: Proposal }) =>
      unwrap(api.PUT(`${one}/proposal`, {
        params: { path: { workspace_id: workspaceId, run_id: run.id } },
        body: { version: run.version, proposal },
      })),
    onSuccess: update,
  })
}

export function useApplySchema(workspaceId: string) {
  const client = useQueryClient()
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: (run: ImportRun) =>
      unwrap(api.POST(`${one}/schema`, {
        params: { path: { workspace_id: workspaceId, run_id: run.id } },
        body: { version: run.version, fingerprint: run.proposal_fingerprint },
      })),
    onSuccess: (run) => {
      update(run)
      // New node types, relationship types and groups change every workspace view.
      void client.invalidateQueries({ queryKey: workspaceKeys.all(workspaceId) })
    },
  })
}

export function useAnswerQuestions(workspaceId: string) {
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: ({ run, decisions }: { run: ImportRun; decisions: Record<string, "same" | "different"> }) =>
      unwrap(api.POST(`${one}/decisions`, {
        params: { path: { workspace_id: workspaceId, run_id: run.id } },
        body: { version: run.version, decisions },
      })),
    onSuccess: update,
  })
}

export function useStageBatch(workspaceId: string) {
  const client = useQueryClient()
  const update = useRunUpdate(workspaceId)
  return useMutation({
    mutationFn: (run: ImportRun) =>
      unwrap(api.POST(`${one}/stage`, {
        params: { path: { workspace_id: workspaceId, run_id: run.id } },
        body: { version: run.version },
      })),
    onSuccess: (result) => {
      update(result.run)
      void client.invalidateQueries({ queryKey: [...workspaceKeys.all(workspaceId), "change-sets"] })
    },
  })
}

export function useDeleteImport(workspaceId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (runId: string) =>
      unwrap(api.DELETE(one, { params: { path: { workspace_id: workspaceId, run_id: runId } } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: importKeys.all(workspaceId) }),
  })
}
