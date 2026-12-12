import { Sparkle } from "lucide-react"

import { cn } from "@/lib/utils"

export function OctopusAiIcon({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn(
      "relative inline-block size-7 shrink-0 rounded-[28%] bg-linear-to-br from-sky-100 via-violet-100 to-pink-100 ring-1 ring-violet-500/20 ring-inset dark:from-sky-950 dark:via-violet-950 dark:to-fuchsia-950 dark:ring-violet-400/35",
      className,
    )}>
      <span className="brand-logo absolute inset-[12.5%] bg-linear-to-br from-blue-700 via-violet-600 to-fuchsia-600 dark:from-sky-300 dark:via-violet-400 dark:to-pink-400" />
      <Sparkle className="absolute top-[6%] right-[6%] size-[35%] fill-current text-violet-700 dark:text-pink-200" strokeWidth={1.5} />
    </span>
  )
}
