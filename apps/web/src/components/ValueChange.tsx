export function ValueChange({ before, after, afterLabel = "Proposed value" }: {
  before?: string
  after?: string
  afterLabel?: string
}) {
  if (before === after) return <>{after}</>
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {before !== undefined ? (
        <del className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-red-800 line-through dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          <span className="sr-only">Previous value </span>{before}
        </del>
      ) : null}
      {before !== undefined && after !== undefined ? (
        <span aria-hidden="true" className="text-muted-foreground">→</span>
      ) : null}
      {after !== undefined ? (
        <ins className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800 no-underline dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
          <span className="sr-only">{afterLabel} </span>{after}
        </ins>
      ) : null}
    </span>
  )
}
