import type { Datatype, PropertyDef } from "@/api/types"

/** The thirteen datatypes with human labels. The server is the authority on what is accepted. */
export const DATATYPES: readonly { value: Datatype; label: string; hint: string }[] = [
  { value: "short_text", label: "Short text", hint: "Up to 500 characters" },
  { value: "long_text", label: "Long text", hint: "Up to 20,000 characters" },
  { value: "number", label: "Number", hint: "Decimal number; empty means unknown, not zero" },
  { value: "percentage", label: "Percentage", hint: "0 to 100" },
  { value: "money", label: "Money", hint: "Amount and ISO 4217 currency" },
  { value: "boolean", label: "Yes / No", hint: "Empty means unknown" },
  { value: "date", label: "Date", hint: "Calendar date" },
  { value: "date_range", label: "Date range", hint: "Start and end; either may be unknown, the end may be open" },
  { value: "single_select", label: "Single select", hint: "One option from a list" },
  { value: "multi_select", label: "Multi select", hint: "Several options from a list" },
  { value: "url", label: "URL", hint: "Web address" },
  { value: "user_ref", label: "Workspace user", hint: "A member of this workspace" },
  { value: "text_list", label: "Text list", hint: "Several short texts, one per line, such as responsibilities" },
]

/**
 * Datatypes whose default can be a value, entered with the entity form's PropertyField widget.
 * user_ref defaults are limited to Empty or Not applicable by ruling.
 */
export const VALUE_DEFAULT_DATATYPES: ReadonlySet<string> = new Set([
  "short_text",
  "long_text",
  "number",
  "percentage",
  "money",
  "boolean",
  "date",
  "date_range",
  "single_select",
  "multi_select",
  "url",
  "text_list",
])

export function datatypeLabel(datatype: string): string {
  return DATATYPES.find((d) => d.value === datatype)?.label ?? datatype
}

export function isSelectType(datatype: string): boolean {
  return datatype === "single_select" || datatype === "multi_select"
}

export const RESERVED_PROPERTY_KEYS: readonly string[] = ["display_name", "lifecycle"]
export const KEY_PATTERN = /^[a-z][a-z0-9_]{0,62}$/

/** Mirrors the server derivation for a live preview only (lowercase, non-alnum to _, collapse, trim). */
export function deriveKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^[0-9_]+/, "")
    .slice(0, 63)
}

export const COLOR_PRESETS = [
  { value: "#1343F0", name: "Blue" },
  { value: "#10b981", name: "Green" },
  { value: "#f59e0b", name: "Amber" },
  { value: "#ef4444", name: "Red" },
  { value: "#8b5cf6", name: "Violet" },
  { value: "#ec4899", name: "Pink" },
  { value: "#14b8a6", name: "Teal" },
  { value: "#64748b", name: "Slate" },
]

/** Node types can also have no colour: the node takes the graph's background, with an outline. */
export const NODE_COLOR_PRESETS = [{ value: "none", name: "No color" }, ...COLOR_PRESETS]

/** Whether a value (not just Empty/Not applicable) can be chosen as the default of `def`. */
export function valueDefaultAllowed(def: PropertyDef): boolean {
  if (!VALUE_DEFAULT_DATATYPES.has(def.datatype)) return false
  return !isSelectType(def.datatype) || def.options.some((o) => !o.deprecated)
}
