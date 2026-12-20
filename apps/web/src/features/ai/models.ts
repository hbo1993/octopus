import { useState } from "react"

import type { components } from "@/api/schema"

export type ChatModel = components["schemas"]["ChatModel"]

/** The models a person can pick for Octopilot. The server accepts only these and maps each to one model. */
export const CHAT_MODELS: { key: ChatModel; label: string; hint: string }[] = [
  { key: "auto", label: "Auto", hint: "Recommended. Uses Octopus's default model for every request." },
  { key: "sonnet", label: "Sonnet 5.5", hint: "Fast and capable, for everyday questions and changes." },
  { key: "opus", label: "Opus 5.5", hint: "Most capable, for complex questions. Slower." },
  { key: "haiku", label: "Haiku 5.5", hint: "Fastest, for quick lookups." },
]

const storageKey = "octopus.ai.model"

function readModel(): ChatModel {
  try {
    const saved = localStorage.getItem(storageKey)
    return CHAT_MODELS.some((m) => m.key === saved) ? (saved as ChatModel) : "auto"
  } catch {
    return "auto"
  }
}

/** The chosen model, remembered in this browser. Auto by default. */
export function useChatModel() {
  const [model, setModel] = useState<ChatModel>(readModel)
  const choose = (next: ChatModel) => {
    setModel(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // The choice still applies to the open page.
    }
  }
  return [model, choose] as const
}
