export interface Highlight {
  id: string
  start: number
  end: number
  reviewed: boolean
}

/** All ranges are half-open, measured in UTF-16 units in the exact editor text. */
export function splitsPair(text: string, pos: number): boolean {
  const before = text.charCodeAt(pos - 1)
  const after = text.charCodeAt(pos)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** Apply only the changed span so ProseMirror can map the live caret through an edit. */
export function textPatch(previous: string, next: string) {
  let start = 0
  while (start < previous.length && previous[start] === next[start]) start++
  if (splitsPair(previous, start) || splitsPair(next, start)) start--

  let end = previous.length
  let nextEnd = next.length
  while (end > start && nextEnd > start && previous[end - 1] === next[nextEnd - 1]) {
    end--
    nextEnd--
  }
  if (splitsPair(previous, end) || splitsPair(next, nextEnd)) {
    end++
    nextEnd++
  }
  return { start, end, replacement: next.slice(start, nextEnd) }
}

/** Split overlapping decorations without giving reviewed text priority over open issues. */
export function highlightRuns(text: string, highlights: Highlight[], active: string | null) {
  const edges = new Map<number, Highlight[]>()
  for (const h of highlights) {
    if (
      !Number.isInteger(h.start) ||
      !Number.isInteger(h.end) ||
      h.start < 0 ||
      h.start >= h.end ||
      h.end > text.length ||
      splitsPair(text, h.start) ||
      splitsPair(text, h.end)
    )
      continue
    for (const offset of [h.start, h.end]) {
      const list = edges.get(offset)
      if (list) list.push(h)
      else edges.set(offset, [h])
    }
  }
  const runs = []
  const live = new Set<Highlight>()
  let start = 0
  for (const end of [...edges.keys()].sort((a, b) => a - b)) {
    if (live.size) {
      const matches = [...live]
      const selected = matches.find((h) => h.id === active)
      const visible = selected ?? matches.find((h) => !h.reviewed) ?? matches[0]
      if (visible) {
        runs.push({
          start,
          end,
          id: visible.id,
          reviewed: visible.reviewed,
          active: Boolean(selected),
          ids: [...new Set(matches.map((h) => h.id))],
        })
      }
    }
    for (const h of edges.get(end)!) {
      if (h.start === end) live.add(h)
      else live.delete(h)
    }
    start = end
  }
  return runs
}
