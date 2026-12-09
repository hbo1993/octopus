import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { seededRandom } from "../src/graph/seed.ts"
import type { CanvasEdge } from "../src/graph/types.ts"
import type {
  BenchClaim,
  BenchDataset,
  BenchDatasetName,
  BenchNode,
  BenchNodeType,
  BenchRelationshipType,
} from "./types.ts"

export const BENCH_SEED = 20261209
export const DATASET_NAMES: BenchDatasetName[] = ["S", "M", "L", "hub", "parallel", "labels"]

const NODE_TYPES: BenchNodeType[] = [
  { key: "organisation", label: "Organisation", color: "#2563eb", shape: "round-rectangle", iconKey: "building-2", association: false },
  { key: "person", label: "Person", color: "#16a34a", shape: "ellipse", iconKey: "user", association: false },
  { key: "project", label: "Project", color: "#9333ea", shape: "round-rectangle", iconKey: "folder-kanban", association: false },
  { key: "decision", label: "Decision", color: "#ea580c", shape: "diamond", iconKey: "gavel", association: false },
  { key: "risk", label: "Risk", color: "#dc2626", shape: "triangle", iconKey: "triangle-alert", association: false },
  { key: "document", label: "Document", color: "#64748b", shape: "rectangle", iconKey: "file-text", association: false },
  { key: "meeting", label: "Meeting", color: "#0891b2", shape: "round-rectangle", iconKey: "calendar", association: false },
  { key: "workstream", label: "Workstream", color: "#ca8a04", shape: "hexagon", iconKey: "layers", association: false },
  { key: "assignment", label: "Assignment", color: "#db2777", shape: "octagon", iconKey: "link-2", association: true },
  { key: "contract", label: "Contract", color: "#0d9488", shape: "octagon", iconKey: "file-signature", association: true },
]

const REL = (
  key: string,
  forwardLabel: string,
  inverseLabel: string,
  sourceTypes: string[] | null,
  targetTypes: string[] | null,
  symmetric = false,
): BenchRelationshipType => ({ key, forwardLabel, inverseLabel, symmetric, sourceTypes, targetTypes })

const REL_TYPES: BenchRelationshipType[] = [
  REL("works_for", "works for", "employs", ["person"], ["organisation"]),
  REL("owns", "owns", "owned by", ["person"], ["project"]),
  REL("part_of", "is part of", "includes", ["workstream"], ["project"]),
  REL("decided_in", "decided in", "decided", ["decision"], ["meeting"]),
  REL("affects", "affects", "affected by", ["decision", "risk"], ["project", "workstream"]),
  REL("mitigated_by", "mitigated by", "mitigates", ["risk"], ["workstream"]),
  REL("documents", "documents", "documented by", ["document"], null),
  REL("attended", "attended", "attended by", ["person"], ["meeting"]),
  REL("collaborates_with", "collaborates with", "collaborates with", ["person"], ["person"], true),
  REL("partner_of", "partner of", "partner of", ["organisation"], ["organisation"], true),
  REL("participates_in", "has participant", "participates in", ["assignment", "contract"], ["person", "organisation", "project"]),
  REL("relates_to", "relates to", "relates to", null, null),
]

/** Share of non-association relationship picks; participates_in is generated per association node. */
const REL_WEIGHTS: Record<string, number> = {
  works_for: 14, owns: 4, part_of: 5, decided_in: 6, affects: 8, mitigated_by: 4,
  documents: 14, attended: 18, collaborates_with: 12, partner_of: 3, relates_to: 12,
}

const TYPE_SHARE: [string, number][] = [
  ["organisation", 0.07], ["project", 0.07], ["decision", 0.1], ["risk", 0.08], ["document", 0.14],
  ["meeting", 0.08], ["workstream", 0.05], ["assignment", 0.06], ["contract", 0.03],
]

const BADGES = ["priority", "needs-review", "blocked", "watch"]
const CLAIM_TYPES: BenchClaim["claimType"][] = ["fact", "observation", "assessment", "assumption", "proposal"]
const VERIFICATIONS: BenchClaim["verification"][] = ["unverified", "verified", "disputed"]
const CLAIM_BEARERS = new Set(["decision", "risk", "document"])

const SIZES = {
  S: { nodes: 300, edges: 700 },
  M: { nodes: 1000, edges: 2500 },
  L: { nodes: 5000, edges: 12000 },
  hub: { nodes: 500, edges: 1000 },
  parallel: { nodes: 150, edges: 300 },
  labels: { nodes: 300, edges: 600 },
} satisfies Record<BenchDatasetName, { nodes: number; edges: number }>

export const HUB_DEGREE = 150
export const PARALLEL_EDGES = 40

const pad = (n: number, width: number) => String(n).padStart(width, "0")

type Rand = () => number
const int = (r: Rand, n: number) => Math.floor(r() * n)
const pick = <T,>(r: Rand, items: readonly T[]): T => items[int(r, items.length)]

function pickWeighted(r: Rand, weights: Record<string, number>): string {
  const entries = Object.entries(weights)
  let roll = r() * entries.reduce((sum, [, w]) => sum + w, 0)
  for (const [key, w] of entries) {
    roll -= w
    if (roll < 0) return key
  }
  return entries[entries.length - 1][0]
}

const typeByKey = new Map(NODE_TYPES.map((t) => [t.key, t]))
const relByKey = new Map(REL_TYPES.map((t) => [t.key, t]))

function typeCounts(total: number): [string, number][] {
  const counts: [string, number][] = TYPE_SHARE.map(([key, share]) => [key, Math.round(total * share)])
  const used = counts.reduce((sum, [, n]) => sum + n, 0)
  return [["person", total - used], ...counts]
}

function buildNodes(r: Rand, total: number): BenchNode[] {
  // Types are interleaved by shuffling the type sequence (Fisher-Yates on the seeded PRNG).
  const sequence: string[] = typeCounts(total).flatMap(([key, n]) => Array<string>(n).fill(key))
  for (let i = sequence.length - 1; i > 0; i--) {
    const j = int(r, i + 1)
    ;[sequence[i], sequence[j]] = [sequence[j], sequence[i]]
  }
  const labelPrefix: Record<string, string> = {
    organisation: "Demo Org", person: "Demo Person", project: "Demo Project", decision: "Demo Decision",
    risk: "Demo Risk", document: "Demo Doc", meeting: "Demo Meeting", workstream: "Demo Workstream",
    assignment: "Demo Assignment", contract: "Demo Contract",
  }
  return sequence.map((typeKey, i): BenchNode => {
    const type = typeByKey.get(typeKey)!
    const badges = r() < 0.25 ? [...new Set([pick(r, BADGES), ...(r() < 0.3 ? [pick(r, BADGES)] : [])])] : []
    return {
      id: `n${pad(i + 1, 5)}`,
      label: `${labelPrefix[typeKey]} ${pad(i + 1, 4)}`,
      typeKey,
      color: type.color,
      isDraft: r() < 0.05,
      shape: type.shape,
      iconKey: type.iconKey,
      badges,
      claim: CLAIM_BEARERS.has(typeKey) ? { claimType: pick(r, CLAIM_TYPES), verification: pick(r, VERIFICATIONS) } : null,
      association: null,
    }
  })
}

class EdgeBuilder {
  readonly edges: CanvasEdge[] = []
  private readonly pairs = new Set<string>()

  /** Adds an edge; symmetric types are stored with source < target. Returns false on duplicate. */
  add(typeKey: string, a: string, b: string, allowParallel = false): boolean {
    const rel = relByKey.get(typeKey)!
    const [source, target] = rel.symmetric && a > b ? [b, a] : [a, b]
    const pair = source < target ? `${source}|${target}` : `${target}|${source}`
    if (!allowParallel && this.pairs.has(pair)) return false
    this.pairs.add(pair)
    this.edges.push({
      id: `e${pad(this.edges.length + 1, 5)}`,
      source,
      target,
      label: rel.forwardLabel,
      symmetric: rel.symmetric,
    })
    return true
  }
}

interface Build {
  nodes: BenchNode[]
  builder: EdgeBuilder
  byType: Map<string, BenchNode[]>
}

function indexByType(nodes: BenchNode[], exclude?: Set<string>): Map<string, BenchNode[]> {
  const byType = new Map<string, BenchNode[]>()
  for (const n of nodes) {
    if (exclude?.has(n.id)) continue
    byType.set(n.typeKey, [...(byType.get(n.typeKey) ?? []), n])
  }
  return byType
}

function candidates(byType: Map<string, BenchNode[]>, types: string[] | null): BenchNode[] {
  return types === null ? [...byType.values()].flat() : types.flatMap((t) => byType.get(t) ?? [])
}

/** Association nodes get two participants and two participates_in edges each. */
function addAssociations(r: Rand, build: Build, exclude: Set<string>) {
  const pool = indexByType(build.nodes, exclude)
  for (const node of build.nodes) {
    if (!typeByKey.get(node.typeKey)!.association || exclude.has(node.id)) continue
    const [first, second] =
      node.typeKey === "assignment"
        ? [pick(r, pool.get("person")!), pick(r, pool.get("project")!)]
        : [pick(r, pool.get("organisation")!), pick(r, pool.get("organisation")!)]
    if (first.id === second.id) {
      // Contract between the same organisation twice: pick a different counterparty deterministically.
      const orgs = pool.get("organisation")!
      const other = orgs[(orgs.indexOf(first) + 1) % orgs.length]
      node.association = { participants: [first.id, other.id] }
    } else {
      node.association = { participants: [first.id, second.id] }
    }
    for (const participant of node.association.participants) build.builder.add("participates_in", node.id, participant)
  }
}

function fillEdges(r: Rand, build: Build, target: number, exclude: Set<string>) {
  const pool = indexByType(build.nodes, exclude)
  const plain = new Set(build.nodes.filter((n) => typeByKey.get(n.typeKey)!.association).map((n) => n.id))
  // Association nodes only connect through participates_in.
  const usable = (list: BenchNode[]) => list.filter((n) => !plain.has(n.id))
  let guard = target * 200
  while (build.builder.edges.length < target) {
    if (guard-- <= 0) throw new Error("edge generation did not converge")
    const rel = relByKey.get(pickWeighted(r, REL_WEIGHTS))!
    const sources = usable(candidates(pool, rel.sourceTypes))
    const targets = usable(candidates(pool, rel.targetTypes))
    const source = pick(r, sources)
    const dest = pick(r, targets)
    if (source.id === dest.id) continue
    build.builder.add(rel.key, source.id, dest.id)
  }
}

function baseGraph(r: Rand, nodes: number, edges: number, exclude = new Set<string>()): Build {
  const list = buildNodes(r, nodes)
  const build: Build = { nodes: list, builder: new EdgeBuilder(), byType: indexByType(list) }
  addAssociations(r, build, exclude)
  fillEdges(r, build, edges, exclude)
  return build
}

const ARABIC = "عنصر تجريبي"
const CJK = "演示节点"
const LATIN = ["Démo Élément Zürich", "Démo Société Genève", "Demo Ünternehmen Köln", "Demo Équipe Málaga"]
const LONG_TAIL =
  "extended synthetic label used to exercise truncation wrapping and overlap handling in graph node rendering"
/** Long right-to-left labels (≥ 80 characters with the prefix) for RTL truncation and announcement checks. */
const ARABIC_LONG_TAIL =
  "تسمية تجريبية طويلة جدا تستخدم لاختبار الاقتطاع والالتفاف ومعالجة التداخل عند عرض عقد الرسم البياني"
/** Long CJK labels (≥ 80 characters with the prefix): wide glyphs without spaces to break on. */
const CJK_LONG_TAIL =
  "这是一个用于测试图形节点渲染中截断换行与重叠处理的超长合成标签名称其中不包含任何真实数据仅供基准测试使用以及键盘朗读检查和布局稳定性验证同时覆盖宽字符的测量与省略号显示效果"

function applyLabels(r: Rand, nodes: BenchNode[]) {
  const order = nodes.map((_, i) => i)
  for (let i = order.length - 1; i > 0; i--) {
    const j = int(r, i + 1)
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  order.forEach((index, rank) => {
    const node = nodes[index]
    const num = pad(index + 1, 4)
    if (rank < 15) node.label = `${pick(r, LATIN)} ${num}`
    else if (rank < 30) node.label = `${ARABIC} ${num}`
    else if (rank < 45) node.label = `${CJK} ${num}`
    else if (rank < 50) node.label = `Demo Long Label ${num}: ${LONG_TAIL}`
    else if (rank < 54) node.label = `${ARABIC} ${num}: ${ARABIC_LONG_TAIL}`
    else if (rank < 58) node.label = `${CJK} ${num}：${CJK_LONG_TAIL}`
  })
}

export function generateDataset(name: BenchDatasetName, seed: number): BenchDataset {
  const r = seededRandom(seed)
  const size = SIZES[name]
  let build: Build
  let focusId: string

  if (name === "hub") {
    const probe = buildNodes(seededRandom(seed), size.nodes)
    // Reserve the hub (first organisation) so no random edge touches it.
    const hubId = probe.find((n) => n.typeKey === "organisation")!.id
    build = baseGraph(r, size.nodes, size.edges - HUB_DEGREE, new Set([hubId]))
    const hub = build.nodes.find((n) => n.id === hubId)!
    const neighbours = build.nodes.filter((n) => n.id !== hubId && !typeByKey.get(n.typeKey)!.association)
    for (let i = neighbours.length - 1; i > 0; i--) {
      const j = int(r, i + 1)
      ;[neighbours[i], neighbours[j]] = [neighbours[j], neighbours[i]]
    }
    for (const n of neighbours.slice(0, HUB_DEGREE)) {
      const type = n.typeKey === "person" ? "works_for" : n.typeKey === "organisation" ? "partner_of" : "relates_to"
      if (type === "works_for") build.builder.add(type, n.id, hub.id)
      else build.builder.add(type, hub.id, n.id)
    }
    focusId = hub.id
  } else if (name === "parallel") {
    build = baseGraph(r, size.nodes, size.edges - PARALLEL_EDGES)
    const people = build.nodes.filter((n) => n.typeKey === "person")
    const linked = new Set(build.builder.edges.flatMap((e) => [`${e.source}|${e.target}`, `${e.target}|${e.source}`]))
    const a = people[0]
    const b = people.find((p) => p.id !== a.id && !linked.has(`${a.id}|${p.id}`))!
    // Distinct relationships between the same pair (different types and repeats, each with its own id).
    for (let i = 0; i < PARALLEL_EDGES; i++) {
      build.builder.add(i % 2 === 0 ? "relates_to" : "collaborates_with", a.id, b.id, true)
    }
    focusId = a.id
  } else {
    build = baseGraph(r, size.nodes, size.edges)
    if (name === "labels") applyLabels(r, build.nodes)
    focusId = build.nodes.find((n) => n.typeKey === "project")!.id
  }

  return {
    name,
    seed,
    ontology: { nodeTypes: NODE_TYPES, relationshipTypes: REL_TYPES },
    elements: { nodes: build.nodes, edges: build.builder.edges },
    focusId,
  }
}

export function serializeDataset(dataset: BenchDataset): string {
  return JSON.stringify(dataset) + "\n"
}

export function fixturesDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures/synthetic/graph-bench")
}

function main() {
  const dir = fixturesDir()
  mkdirSync(dir, { recursive: true })
  for (const name of DATASET_NAMES) {
    const file = path.join(dir, `${name}.json`)
    writeFileSync(file, serializeDataset(generateDataset(name, BENCH_SEED)))
    console.log(`wrote ${file}`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
