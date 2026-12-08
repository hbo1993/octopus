const dateFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
})

function safe(value: string, format: Intl.DateTimeFormat) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "Unknown" : format.format(date)
}

export const formatDate = (value: string) => safe(value, dateFormat)
export const formatDateTime = (value: string) => safe(value, dateTimeFormat)

export function shortId(id: string) {
  return id.slice(0, 8)
}
