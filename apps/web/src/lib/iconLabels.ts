import { GRAPH_ICON_KEYS } from "@/graph/iconSet"

/** Human names for the curated icon keys (lucide names), shown in the icon picker. */
const ICON_LABELS: Record<string, string> = {
  box: "Box",
  briefcase: "Briefcase",
  "building-2": "Building",
  calendar: "Calendar",
  circle: "Circle",
  "file-signature": "Signed document",
  "file-text": "Document",
  flag: "Flag",
  "folder-kanban": "Project folder",
  gavel: "Gavel",
  layers: "Layers",
  lightbulb: "Lightbulb",
  "link-2": "Link",
  "map-pin": "Location",
  tag: "Tag",
  target: "Target",
  "triangle-alert": "Warning",
  user: "User",
  users: "Users",
  landmark: "Government / institution",
  handshake: "Partnership",
  server: "System / server",
  database: "Database",
  cpu: "Technology",
  "app-window": "Application",
  cloud: "Cloud",
  network: "Network",
  shield: "Security / risk",
  scale: "Regulation / policy",
  banknote: "Money / budget",
  receipt: "Invoice",
  "chart-line": "Metric / KPI",
  "graduation-cap": "Education / training",
  award: "Certification",
  rocket: "Launch / initiative",
  wrench: "Service / maintenance",
  package: "Product / deliverable",
  globe: "Country / region",
  "message-square": "Conversation / interaction",
  mail: "Email / communication",
  phone: "Call",
  "clipboard-list": "Requirement / checklist",
  bug: "Issue / defect",
  "book-open": "Knowledge / documentation",
  "user-cog": "Role",
  sparkles: "AI / use case",
  factory: "Plant / operations",
}

export function isKnownIcon(key: string | null | undefined): key is string {
  return typeof key === "string" && (GRAPH_ICON_KEYS as readonly string[]).includes(key)
}

/** Visible name of an icon key; falls back to the key itself. */
export function iconLabel(key: string): string {
  return ICON_LABELS[key] ?? key
}
