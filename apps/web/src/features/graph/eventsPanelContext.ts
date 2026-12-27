import { createContext, useContext } from "react"

/** The record whose events the side panel lists, and the event to bring into view. */
export type EventsPanelTarget = { nodeId: string; nodeTypeId?: string; focusEventId?: string }

/**
 * Opens the Events panel in place of Octopilot. Provided by the graph page only; elsewhere (the
 * entity page) it is null and an event's click does nothing more than its hover card.
 */
export const EventsPanelContext = createContext<((target: EventsPanelTarget) => void) | null>(null)

export function useOpenEventsPanel() {
  return useContext(EventsPanelContext)
}
