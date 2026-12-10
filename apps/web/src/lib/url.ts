/** True only for absolute http(s) URLs: the only values ever rendered as links (untrusted text stays plain text). */
export function isSafeUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}
