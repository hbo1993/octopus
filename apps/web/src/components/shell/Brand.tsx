import { Link } from "@tanstack/react-router"

/** Wordmark with a small ink "node" glyph. */
export function Brand() {
  return (
    <Link
      to="/workspaces"
      className="flex items-center gap-2 rounded-md px-1 text-sm font-semibold tracking-tight"
      aria-label="Octopus — all workspaces"
    >
      <svg aria-hidden viewBox="0 0 20 20" className="size-5 text-ink">
        <circle cx="10" cy="10" r="3.2" fill="currentColor" />
        <circle cx="3.5" cy="4.5" r="1.6" fill="currentColor" opacity=".55" />
        <circle cx="16.5" cy="4.5" r="1.6" fill="currentColor" opacity=".55" />
        <circle cx="3.5" cy="15.5" r="1.6" fill="currentColor" opacity=".55" />
        <circle cx="16.5" cy="15.5" r="1.6" fill="currentColor" opacity=".55" />
        <path
          d="M4.7 5.6 8 8.4M15.3 5.6 12 8.4M4.7 14.4 8 11.6M15.3 14.4 12 11.6"
          stroke="currentColor"
          strokeWidth="1.2"
          opacity=".55"
        />
      </svg>
      <span>Octopus</span>
    </Link>
  )
}
