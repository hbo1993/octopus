import { cn } from "@/lib/utils"

/** The Octopus AI mark. Decorative: every use sits next to the "Octopus AI" text or label. */
export function OctopusAiIcon({ className }: { className?: string }) {
  return (
    <img src="/brand/octopus-ai-mark.svg" alt="" aria-hidden="true" draggable={false}
      className={cn("inline-block size-7 shrink-0 select-none", className)} />
  )
}
