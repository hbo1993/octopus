import { useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"

import { Button } from "@/components/ui/button"
import { AiPanel } from "@/features/ai/AiPanel"
import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"
import { WorkspaceEventsPanel } from "@/features/graph/EventsPanel"
import { cn } from "@/lib/utils"

const dockedQuery = "(min-width: 64rem)"
const isDocked = () => window.matchMedia(dockedQuery).matches
function subscribeToLayout(changed: () => void) {
  const query = window.matchMedia(dockedQuery)
  query.addEventListener("change", changed)
  return () => query.removeEventListener("change", changed)
}
const noSubscription = () => () => {}
const findHeaderSlot = () => document.getElementById("topbar-tools")

/**
 * The Client tab's side panel, as on the Graph tab: the workspace's events by default, and Octopilot in
 * their place when the header's Octopilot button is pressed. Closing the chat brings the events back.
 */
export function ClientSidePanel({ workspaceId }: { workspaceId: string }) {
  const docked = useSyncExternalStore(subscribeToLayout, isDocked)
  const headerSlot = useSyncExternalStore(noSubscription, findHeaderSlot, () => null)
  const [showAi, setShowAi] = useState(false)
  const [eventsPreference, setEventsPreference] = useState<boolean | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const showEvents = !showAi && (eventsPreference ?? docked)

  function closeAi() {
    setShowAi(false)
    setEventsPreference(null)
    toggle.current?.focus()
  }

  return (
    <>
      {headerSlot ? createPortal(
        <Button ref={toggle} type="button" size="sm" variant="ghost"
          className={cn("ml-1 h-8 gap-1.5 rounded-[7px] pr-2.5 pl-1.5 text-[13px] text-header-fg/85 hover:bg-white/10 hover:text-header-fg",
            "aria-expanded:bg-white/12 aria-expanded:text-header-fg")}
          aria-label="Ask Octopilot" aria-controls="octopus-ai" aria-expanded={showAi}
          onClick={() => {
            if (showAi) closeAi()
            else {
              setShowAi(true)
              window.requestAnimationFrame(() => document.getElementById("octopus-ai-title")?.focus())
            }
          }}>
          <OctopusAiIcon className="size-5" />
          <span className="hidden md:inline">Octopilot</span>
        </Button>, headerSlot) : null}
      {showEvents ? <WorkspaceEventsPanel workspaceId={workspaceId} onClose={() => setEventsPreference(false)} /> : null}
      <AiPanel key={workspaceId} workspaceId={workspaceId} open={showAi} onClose={closeAi} onAnswerEvidence={() => {}} />
    </>
  )
}
