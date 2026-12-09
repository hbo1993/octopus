import type { Datatype } from "@/api/types"

/** CP2 datatypes with human labels. The server is the authority on what is accepted. */
export const DATATYPES: readonly { value: Datatype; label: string; hint: string }[] = [
  { value: "short_text", label: "Short text", hint: "Up to 500 characters" },
  { value: "long_text", label: "Long text", hint: "Up to 20,000 characters" },
  { value: "number", label: "Number", hint: "Decimal number; empty means unknown, not zero" },
  { value: "percentage", label: "Percentage", hint: "0 to 100" },
  { value: "boolean", label: "Yes / No", hint: "Empty means unknown" },
  { value: "date", label: "Date", hint: "Calendar date" },
  { value: "single_select", label: "Single select", hint: "One option from a list" },
  { value: "multi_select", label: "Multi select", hint: "Several options from a list" },
  { value: "url", label: "URL", hint: "Web address" },
]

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

export const NODE_TYPE_COLORS = [
  { value: "#1343F0", name: "Blue" },
  { value: "#10b981", name: "Green" },
  { value: "#f59e0b", name: "Amber" },
  { value: "#ef4444", name: "Red" },
  { value: "#8b5cf6", name: "Violet" },
  { value: "#ec4899", name: "Pink" },
  { value: "#14b8a6", name: "Teal" },
  { value: "#64748b", name: "Slate" },
]
