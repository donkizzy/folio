import { textPatch, splitsPair } from './editor-utils'

export type Mode = 'local' | 'space'
export type Feature = {
  id: string
  description: string
  importance: number
  fidelity?: number
  ranges: { start: number; end: number; activation: number }[]
}
export type Section = {
  start: number
  end: number
  score: number
  tokenCount: number | null
  threshold: number | null
  logit: number | null
  bias: number | null
  model: string
  tau: number
  features: Feature[]
}
export type Hit = { start: number; end: number; feature: Feature }
export type Group = {
  start: number
  end: number
  section: number
  features: Feature[]
  hits: Hit[]
  id: string
  signature: string
  unmapped: boolean
}
export type Scan = { receipt?: string; mode: Mode; sections: Section[]; revision: number }
export type Decision = { edited?: boolean; start: number; end: number; signature: string; scope: string }
export type Draft = {
  resume?: ReviewQueue
  cursor?: string
  text: string
  kept: Decision[]
  edits: number
  scan: Scan | null
  title: string
}

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })
export function groupFeatures(text: string, sections: Section[]): Group[] {
  const groups: Group[] = []
  let cursor = 0
  sections.forEach((s, i) => {
    if (
      s.start !== cursor ||
      s.end <= s.start ||
      s.end > text.length ||
      !Number.isFinite(s.score) ||
      s.score < 0 ||
      s.score > 1
    )
      throw Error('Incomplete scan. Please retry.')
    cursor = s.end
    const local: Group[] = []
    const chunk = text.slice(s.start, s.end)
    for (const { segment, index } of sentences.segment(chunk)) {
      const start = s.start + index + segment.length - segment.trimStart().length
      const end = s.start + index + segment.trimEnd().length
      if (end <= start) continue
      const prev = local.at(-1)
      if (
        prev &&
        /^(we|she|he|i|they|you) \w+ /i.test(segment) &&
        text.slice(prev.start, prev.end).startsWith(segment.split(' ').slice(0, 2).join(' ') + ' ') &&
        !text.slice(prev.end, start).includes('\n') &&
        end - prev.start < 230
      ) {
        prev.end = end
      } else
        local.push({
          start,
          end,
          section: i,
          features: [],
          hits: [],
          id: i + '-' + start,
          signature: '',
          unmapped: false,
        })
    }
    const other: Group = {
      start: s.start,
      end: s.end,
      section: i,
      features: [],
      hits: [],
      id: 'other-' + i,
      signature: '',
      unmapped: true,
    }
    for (const feature of s.features) {
      if (feature.importance <= 0) continue
      let seen = false
      for (const r of feature.ranges) {
        if (
          !(
            Number.isInteger(r.start) &&
            Number.isInteger(r.end) &&
            r.start >= s.start &&
            r.end <= s.end &&
            r.end > r.start
          ) ||
          splitsPair(text, r.start) ||
          splitsPair(text, r.end)
        )
          throw Error('Highlight alignment failed. Please retry.')
        let matched = false
        for (const g of local) {
          if (g.start >= r.end) break
          if (g.end <= r.start) continue
          let start = Math.max(g.start, r.start),
            end = Math.min(g.end, r.end)
          const slice = text.slice(start, end)
          start += slice.length - slice.trimStart().length
          if (!g.features.includes(feature)) g.features.push(feature)
          if (start < end) g.hits.push({ start, end, feature })
          seen = matched = true
        }
        if (!matched && !other.features.includes(feature)) other.features.push(feature)
      }
      if (!seen && !other.features.includes(feature)) other.features.push(feature)
    }
    for (const g of [...local, other]) {
      if (!g.features.length) continue
      g.features.sort((a, b) => b.importance - a.importance)
      g.signature = JSON.stringify([
        s.model,
        s.tau,
        g.unmapped,
        g.features.map((f) => [f.id, f.description]).sort(),
        g.hits.map((h) => [h.feature.id, h.start - g.start, h.end - g.start]).sort(),
      ])
      groups.push(g)
    }
  })
  if (!text.length || cursor !== text.length)
    throw Error('The detector missed part of this draft. Please retry.')
  return groups.sort(
    (a, b) =>
      Number(a.unmapped) - Number(b.unmapped) ||
      b.features[0].importance - a.features[0].importance ||
      a.start - b.start,
  )
}

export const isKept = (g: Group, kept: Decision[], mode: Mode) =>
  kept.some(
    (k) => k.scope === mode && k.start === g.start && k.end === g.end && k.signature === g.signature,
  )
export function afterEdit(d: Draft, next: string): Draft {
  const patch = textPatch(d.text, next)
  const shift = next.length - d.text.length
  const kept = d.kept.flatMap((k) => {
    if (k.end <= patch.start) return [k]
    if (k.start >= patch.end) return [{ ...k, start: k.start + shift, end: k.end + shift }]
    return []
  })
  return { ...d, text: next, scan: null, kept, resume: undefined, cursor: undefined }
}
export function label(g: Group) {
  if (g.unmapped) return 'Document context'
  const d = g.features[0].description
  if (/exclamation/i.test(d)) return 'Emphasis'
  if (/transition|summariz|conclud/i.test(d)) return 'Transition phrase'
  if (/repeat|repetition/i.test(d)) return 'Repeated wording'
  if (/pronoun|first.person/i.test(d)) return 'Point of view'
  if (/punctuation|comma|period|colon/i.test(d)) return 'Punctuation'
  if (/format|markdown|header|bullet/i.test(d)) return 'Formatting'
  if (/narrative/i.test(d)) return 'Narrative style'
  return 'Word choice'
}

// Capture the order the writer was following. A new scan can reorder, remove
// or introduce signals and can split sections at different boundaries.
type ReviewQueue = {
  scope: Mode
  start: number
  end: number
  signals: string[]
  order: { start: number; end: number; unmapped: boolean }[]
}
const signalKey = (f: Feature) => JSON.stringify([f.id, f.description])

export function queueAfterEdit(
  groups: Group[],
  selected: Group,
  replacement: string,
  scope: Mode,
): ReviewQueue {
  const shift = replacement.length - (selected.end - selected.start)
  const index = groups.indexOf(selected)
  return {
    scope,
    start: selected.start,
    end: selected.start + replacement.length,
    signals: selected.features.map(signalKey),
    order: [...groups.slice(index + 1), ...groups.slice(0, index)].map((g) => ({
      start: g.start >= selected.end ? g.start + shift : g.start,
      end: g.end >= selected.end ? g.end + shift : g.end,
      unmapped: g.unmapped,
    })),
  }
}

export function resumeReview(draft: Draft, groups: Group[], mode: Mode) {
  const kept = draft.kept.filter((k) => groups.some((g) => isKept(g, [k], mode)))
  const queue = draft.resume
  if (!queue || queue.scope !== mode) return { kept, next: null }
  const inside = (g: Group) => !g.unmapped && g.start >= queue.start && g.end <= queue.end
  // The writer has already decided on the accepted wording for these signals.
  // Newly detected signals still need review, even in the edited sentence.
  for (const g of groups) {
    if (inside(g) && g.features.every((f) => queue.signals.includes(signalKey(f)))) {
      kept.push({ start: g.start, end: g.end, signature: g.signature, scope: mode, edited: true })
    }
  }
  const open = groups.filter((g) => !isKept(g, kept, mode))
  const other = open.filter((g) => !inside(g))
  for (const anchor of queue.order) {
    const next = other.find(
      (g) => g.unmapped === anchor.unmapped && g.start === anchor.start && g.end === anchor.end,
    )
    if (next) return { kept, next }
  }
  return { kept, next: other[0] ?? open[0] ?? null }
}
