import {
  AlignLeft, Calendar, CalendarRange, CircleDot, CircleUserRound, Coins, Hash, Link2, Percent, Tags, ToggleLeft, Type,
  type LucideIcon,
} from "lucide-react"

/** A small line icon per property data type (data types are system-defined, never ontology names). */
const DATATYPE_ICON: Record<string, LucideIcon> = {
  short_text: Type,
  long_text: AlignLeft,
  number: Hash,
  percentage: Percent,
  money: Coins,
  boolean: ToggleLeft,
  date: Calendar,
  date_range: CalendarRange,
  single_select: CircleDot,
  multi_select: Tags,
  url: Link2,
  user_ref: CircleUserRound,
}

export function datatypeIcon(datatype: string): LucideIcon {
  return DATATYPE_ICON[datatype] ?? Type
}
