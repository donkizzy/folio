import { describe, expect, it } from 'vitest'
import {
  afterEdit,
  groupFeatures,
  isKept,
  queueAfterEdit,
  resumeReview,
  type Section,
  type Draft,
} from '../src/review'
import example from '../src/example.json'

const makeSection = (start: number, end: number): Section => ({
  start,
  end,
  model: 'test',
  tau: 0.85,
  score: 0.5,
  tokenCount: null,
  threshold: null,
  bias: null,
  logit: null,
  features: [{ id: 'a', description: 'A', importance: 1, ranges: [{ start, end, activation: 1 }] }],
})

describe('review coverage', () => {
  it('covers all positive human-readable evidence, groups overlapping ranges and retains opposing evidence separately', () => {
    const groups = groupFeatures(example.text, example.sections)
    expect(groups.length).toBe(6)
    const ids = groups.flatMap((g) => g.features.map((f) => f.id))
    for (const f of example.sections[0].features) expect(ids.includes(f.id)).toBe(f.importance > 0)
    expect(groups[1].features).toHaveLength(2)
    expect(example.text.slice(groups[0].start, groups[0].end)).toBe('What a relief!')
  })
  it('does not allow a green result for missing sections, invalid ranges or empty bodies', () => {
    expect(() => groupFeatures('bad', [makeSection(0, 1)])).toThrow()
    expect(() => groupFeatures('bad', [makeSection(1, 3)])).toThrow()
    expect(() => groupFeatures('', [])).toThrow()
    const s = makeSection(0, 2)
    s.features[0].ranges[0].end = 1
    expect(() => groupFeatures('🌊', [s])).toThrow()
  })
  it('review decisions survive an offset shift, but not a changed phrase, scope, or reason', () => {
    const text = 'First. Second.'
    const s = makeSection(0, text.length)
    s.features[0].ranges[0].start = 7
    const g = groupFeatures(text, [s])[0]
    const draft: Draft = {
      title: '',
      text,
      kept: [{ start: 7, end: text.length, signature: g.signature, scope: 'space' }],
      scan: null,
      edits: 0,
    }
    const next = afterEdit(draft, 'New. ' + text)
    expect(next.kept[0].start).toBe(12)
    expect(afterEdit(draft, 'First. Seconds.').kept).toHaveLength(0)
    expect(isKept(g, draft.kept, 'space')).toBe(true)
    expect(isKept(g, draft.kept, 'local')).toBe(false)
    s.features[0].description = 'new'
    expect(isKept(groupFeatures(text, [s])[0], draft.kept, 'space')).toBe(false)
  })
  it('groups even positive unmapped signals for explicit review', () => {
    const s = makeSection(0, 4)
    s.features[0].ranges = []
    expect(groupFeatures('Test', [s])[0].unmapped).toBe(true)
  })
  it('keeps distinct groups for repeated sentences in separate sections', () => {
    const g = groupFeatures('TestTest', [makeSection(0, 4), makeSection(4, 8)])
    expect(g.map((x) => x.start)).toEqual([0, 4])
    expect(g[0].id).not.toBe(g[1].id)
  })
})

describe('resuming a review after an edit', () => {
  const body = 'One. Two. Three.'
  const original = groupFeatures(body, [makeSection(0, body.length)])
  const edited = 'One. Two. Third.'
  const changed: Draft = {
    title: '',
    text: edited,
    scan: null,
    edits: 1,
    kept: [
      {
        start: original[0].start,
        end: original[0].end,
        signature: original[0].signature,
        scope: 'space',
      },
    ],
    resume: queueAfterEdit(original, original[2], 'Third.', 'space'),
  }
  it('wraps at the end, skips a kept passage and recognises edited signals', () => {
    const groups = groupFeatures(edited, [makeSection(0, edited.length)])
    const { next, kept } = resumeReview(changed, groups, 'space')
    expect(next).toEqual(groups[1])
    expect(kept).toHaveLength(2)
    expect(kept[1].edited).toBe(true)
  })
  it('keeps a new signal in the edited passage open even if the others disappear', () => {
    const section = makeSection(0, edited.length)
    section.features[0].id = 'different'
    section.features[0].ranges[0].start = original[2].start
    const groups = groupFeatures(edited, [section])
    const { next, kept } = resumeReview(changed, groups, 'space')
    expect(next?.start).toEqual(original[2].start)
    expect(kept).toHaveLength(0)
  })
  it('finishes when only signals covered by the accepted change survive', () => {
    const section = makeSection(0, edited.length)
    section.features[0].ranges[0].start = original[2].start
    const groups = groupFeatures(edited, [section])
    const { next, kept } = resumeReview(changed, groups, 'space')
    expect(next).toBeNull()
    expect(isKept(groups[0], kept, 'space')).toBe(true)
  })
})
