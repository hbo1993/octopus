import { Link } from "@tanstack/react-router"
import { AlertTriangle, Compass, Loader2, ShieldOff, type LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { ApiError, errorMessage } from "@/api/problem"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

function StatePanel({
  icon: Icon,
  title,
  children,
  actions,
  role,
  tone = "neutral",
  className,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  actions?: ReactNode
  role?: "alert" | "status"
  tone?: "neutral" | "danger"
  className?: string
}) {
  return (
    <section
      role={role}
      aria-labelledby="state-title"
      className={cn("mx-auto flex max-w-md flex-col items-start gap-3 px-6 py-16", className)}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-9 place-items-center rounded-md border bg-surface-1",
          tone === "danger" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <Icon className="size-4" />
      </span>
      <h1 id="state-title" className="text-xl font-bold tracking-tight">
        {title}
      </h1>
      {children ? <div className="text-sm text-muted-foreground">{children}</div> : null}
      {actions ? <div className="mt-1 flex flex-wrap gap-2">{actions}</div> : null}
    </section>
  )
}

/** Same copy for non-member and non-existent records (W01: never reveal existence). */
export function NotFoundState({ className }: { className?: string }) {
  return (
    <StatePanel
      icon={Compass}
      title="Not found"
      className={className}
      actions={
        <Button asChild variant="outline" size="sm">
          <Link to="/workspaces">Go to my workspaces</Link>
        </Button>
      }
    >
      This page doesn't exist, or it isn't available to you.
    </StatePanel>
  )
}

export function PermissionDeniedState({
  title = "Administration is limited to workspace administrators",
  children,
  actions,
}: {
  title?: string
  children?: ReactNode
  actions?: ReactNode
}) {
  return (
    <StatePanel icon={ShieldOff} title={title} actions={actions} role="status">
      {children}
    </StatePanel>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const requestId = error instanceof ApiError ? error.requestId : null
  return (
    <StatePanel
      icon={AlertTriangle}
      title="Couldn't load this"
      tone="danger"
      role="alert"
      actions={
        onRetry ? (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        ) : null
      }
    >
      <p>{errorMessage(error)}</p>
      {requestId ? <p className="mt-2 font-mono text-xs text-fg-faint">Request {requestId}</p> : null}
    </StatePanel>
  )
}

export function EmptyState({
  icon,
  title,
  children,
  actions,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  actions?: ReactNode
}) {
  return (
    <StatePanel icon={icon} title={title} actions={actions}>
      {children}
    </StatePanel>
  )
}

export function RedirectingState() {
  return (
    <div role="status" className="flex items-center gap-2 p-8 text-sm text-muted-foreground">
      <Loader2 aria-hidden className="size-4 animate-spin" /> Redirecting to sign in…
    </div>
  )
}

/** Skeleton rows shaped like a table (UI_DESIGN §2.3). */
export function TableSkeleton({ rows = 4, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  )
}

export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6 sm:py-8">
      <Skeleton className="h-6 w-56" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  )
}
