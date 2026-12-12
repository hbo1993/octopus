import type { Direction } from "./geometry"

/** Commands the canvas forwards to its page (UI_DESIGN §3b keyboard model). */
export type KeyCommand =
  | "expand"
  | "collapse"
  | "path"
  | "focus"
  | "connect"
  | "open"
  | "openRelationship"
  | "nextEdge"
  | "prevEdge"
  | "toggleSelect"
  | "clear"

export type CanvasKeyAction =
  | { kind: "move"; direction: Direction; extend: boolean }
  | { kind: "fit" }
  | { kind: "zoom"; factor: number }
  | { kind: "command"; command: KeyCommand }

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" }

/** Map a keydown on the canvas widget to an action, or null to let it through. Pure for unit tests. */
export function canvasKeyAction(event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">): CanvasKeyAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null
  const direction = ARROWS[event.key]
  if (direction) return { kind: "move", direction, extend: event.shiftKey }
  switch (event.key) {
    case "0":
      return { kind: "fit" }
    case "+":
    case "=":
      return { kind: "zoom", factor: 1.2 }
    case "-":
    case "_":
      return { kind: "zoom", factor: 1 / 1.2 }
    case "Enter":
      return { kind: "command", command: event.shiftKey ? "openRelationship" : "open" }
    case " ":
      return { kind: "command", command: "toggleSelect" }
    case "]":
      return { kind: "command", command: "nextEdge" }
    case "[":
      return { kind: "command", command: "prevEdge" }
    case "Escape":
      return { kind: "command", command: "clear" }
  }
  if (event.shiftKey) return event.key.toLowerCase() === "e" ? { kind: "command", command: "collapse" } : null
  switch (event.key.toLowerCase()) {
    case "e":
      return { kind: "command", command: "expand" }
    case "f":
      return { kind: "command", command: "focus" }
    case "c":
      return { kind: "command", command: "connect" }
    case "p":
      return { kind: "command", command: "path" }
  }
  return null
}
