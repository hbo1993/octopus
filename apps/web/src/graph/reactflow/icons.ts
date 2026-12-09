import {
  Box,
  Briefcase,
  Building2,
  Calendar,
  Circle,
  FileSignature,
  FileText,
  Flag,
  FolderKanban,
  Gavel,
  Layers,
  Lightbulb,
  Link2,
  MapPin,
  Tag,
  Target,
  TriangleAlert,
  User,
  Users,
  type LucideIcon,
} from "lucide-react"

/**
 * Bundled ontology icon set (UI_DESIGN §4.9: icons are self-hosted). Icons render as inline React SVG,
 * so no `data:` or remote image sources are needed under the CSP. Keys are lucide icon names; the
 * set is generic (any template can use it), and unknown keys fall back to a neutral glyph. A full
 * product build would generate this table from the ontology icon picker's allowed set.
 */
const ICONS: Record<string, LucideIcon> = {
  box: Box,
  briefcase: Briefcase,
  "building-2": Building2,
  calendar: Calendar,
  circle: Circle,
  "file-signature": FileSignature,
  "file-text": FileText,
  flag: Flag,
  "folder-kanban": FolderKanban,
  gavel: Gavel,
  layers: Layers,
  lightbulb: Lightbulb,
  "link-2": Link2,
  "map-pin": MapPin,
  tag: Tag,
  target: Target,
  "triangle-alert": TriangleAlert,
  user: User,
  users: Users,
}

export function ontologyIcon(key: string | undefined): LucideIcon | null {
  if (!key) return null
  return ICONS[key] ?? Circle
}

/** Black or white icon ink, whichever contrasts more with the node fill (non-text contrast ≥ 3:1). */
export function iconInk(color: string | null): string {
  const m = color && /^#([0-9a-f]{6})$/i.exec(color)
  if (!m) return "#ffffff"
  const n = parseInt(m[1], 16)
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  return (1.05 / (l + 0.05) >= (l + 0.05) / 0.05) ? "#ffffff" : "#0a0a0a"
}
