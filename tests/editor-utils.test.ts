import { describe, expect, it } from 'vitest'
import { highlightRuns, splitsPair, textPatch, type Highlight } from '../src/editor-utils'

describe('editor text offsets', () => {
  it.each([
    ['🌊 go go', '🌊 go sail', 6, 8, 'sail'],
    ['A🌴 B', 'A🌵 B', 1, 3, '🌵'],
    ['A😀 B', 'A🨀 B', 1, 3, '🨀'],
    ['line\n\nline', 'line\nnew\nline', 5, 5, 'new'],
    ['\n\n', '', 0, 2, ''],
    ['', ' a\n\n  ', 0, 0, ' a\n\n  '],
  ] as const)('replaces the precise changed span of %s', (a, b, start, end, replacement) => {
    expect(textPatch(a, b)).toEqual({ start, end, replacement })
    expect(splitsPair(a, start) || splitsPair(a, end)).toBe(false)
  })

  it('allows switching overlapping highlights without accidentally marking either reviewed', () => {
    const text = '🌊 go go'
    const marks: Highlight[] = [
      { id: 'kept', start: 3, end: 8, reviewed: true },
      { id: 'open', start: 6, end: 8, reviewed: false },
    ]
    const runs = highlightRuns(text, marks, null)
    expect(runs.map((r) => [text.slice(r.start, r.end), r.id])).toEqual([
      ['go ', 'kept'],
      ['go', 'open'],
    ])
    expect(runs[1].ids).toEqual(['kept', 'open'])
    expect(highlightRuns(text, marks, 'kept')[1]).toMatchObject({ id: 'kept', active: true })
  })

  it('refuses malformed offsets including partial emoji', () => {
    const marks = [
      [0, 1],
      [1, 2],
      [-1, 2],
      [0, 3],
      [0, 0],
      [0, 1.5],
    ].map(([start, end]) => ({ start, end, id: 'invalid', reviewed: false }))
    expect(highlightRuns('🌊', marks, null)).toEqual([])
  })
})
