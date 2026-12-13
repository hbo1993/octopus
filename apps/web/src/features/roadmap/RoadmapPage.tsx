import roadmap from "./ROADMAP.md?raw"

const [intro, ...sections] = roadmap.trim().split(/\r?\n(?=## )/)
const [title, description] = intro.split(/\r?\n\r?\n/)

export function RoadmapPage() {
  return (
    <article className="mx-auto grid max-w-3xl gap-8 px-4 py-8 sm:px-8 sm:py-10">
      <header className="grid gap-2">
        <h1 className="text-3xl font-bold tracking-tight">{title.slice(2)}</h1>
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">{description}</p>
      </header>
      {sections.map((section) => {
        const [heading, ...items] = section.trim().split(/\r?\n/).filter(Boolean)
        return (
          <section key={heading} className="grid gap-3">
            <h2 className="text-lg font-semibold">{heading.slice(3)}</h2>
            <ul className="divide-y rounded-xl border bg-card text-card-foreground">
              {items.map((item) => {
                const [, label, description] = item.split("**")
                return (
                  <li key={label} className="px-4 py-3 text-sm leading-relaxed">
                    <strong className="font-semibold">{label}</strong>
                    <span className="text-muted-foreground">{description}</span>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </article>
  )
}
