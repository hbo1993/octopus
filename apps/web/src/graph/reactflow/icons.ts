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

import { ICON_INKS, iconInkFor, type GraphIconKey } from "../iconSet"

/** Inline React SVG icons for the shared key set (graph/iconSet.ts), so no image sources are needed under the CSP. */
const ICONS: Record<GraphIconKey, LucideIcon> = {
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
  return (ICONS as Record<string, LucideIcon>)[key] ?? Circle
}

/** Black or white icon ink, whichever contrasts more with the node fill (non-text contrast ≥ 3:1). */
export function iconInk(color: string | null): string {
  return ICON_INKS[iconInkFor(color)]
}

/** Exposed for the SVG file generator (bench/graphIcons.ts), so both libraries draw the same glyphs. */
export const ICON_COMPONENTS = ICONS

