/** Text around the first hit, split so that the hit can be marked. `cut`: the message is longer than what is shown. */
export function excerpt(text: string, query: string, around = 80): { before: string; hit: string; after: string; cut: boolean } {
  const line = text.replace(/\s+/g, ' ').trim()
  const needle = query.replace(/\s+/g, ' ').trim()
  // Lower-casing can change the length of a few letters; then only the mark is off, not the text.
  const at = needle ? line.toLowerCase().indexOf(needle.toLowerCase()) : -1
  if (at < 0) {
    const cut = line.length > around * 2
    return { before: cut ? `${line.slice(0, around * 2)}…` : line, hit: '', after: '', cut }
  }
  const start = Math.max(0, at - around)
  const end = at + needle.length
  return {
    before: `${start ? '…' : ''}${line.slice(start, at)}`,
    hit: line.slice(at, end),
    after: `${line.slice(end, end + around)}${line.length > end + around ? '…' : ''}`,
    cut: start > 0 || line.length > end + around,
  }
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Local calendar days from <input type="date"> as instants: `from` inclusive, `to` exclusive (the next midnight). */
export function dayRange(from: string, to: string): { from?: string; to?: string } {
  const midnight = (day: string, add: number) => {
    const parts = DATE.exec(day)
    return parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]) + add).toISOString() : undefined
  }
  const range: { from?: string; to?: string } = {}
  const start = midnight(from, 0)
  const end = midnight(to, 1)
  if (start) range.from = start
  if (end) range.to = end
  return range
}
