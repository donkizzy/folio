import { describe, expect, it, vi } from 'vitest'
import { compare, createCheck, type Prompt, type Provider, type Reading } from '../src/comparison'
import { fixAll } from '../src/fix-all'
import { SuggestionCache } from '../src/api'
import sample from '../src/example.json'
import { groupFeatures } from '../src/review'

const result = (provider: Provider, ai: number, human = 1 - ai): Reading => ({
  provider,
  ai,
  human,
  middle: 1 - (ai + human),
  version: 'v1',
  label: 'AI',
})
const base = [result('gptzero', 0.7), result('pangram', 0.8)]
describe('external checks', () => {
  it('compares like with like and vetoes conflicting changes', () => {
    expect(compare(base, [...base].reverse())).toBe(0)
    expect(compare(base, [result('gptzero', 0.5), result('pangram', 0.9)])).toBe(-1)
    expect(compare(base, [result('gptzero', 0.5, 0.1), base[1]])).toBe(-1)
    expect(compare(base, [result('gptzero', 0.4), base[1]])).toBe(1)
    expect(compare(base, [result('gptzero', 0.4), result('pangram', 0.7)])).toBe(2)
  })
  it('rejects missing, invalid and changed models', () => {
    for (const next of [
      [],
      [base[0], base[0]],
      [base[0], { ...base[1], version: 'v2' }],
      [base[0], { ...base[1], ai: NaN }],
    ]) {
      expect(() => compare(base, next)).toThrow()
    }
  })
  it('aborts website entry without accepting a pending draft', async () => {
    const signal = new AbortController()
    const prompt = vi.fn()
    const check = createCheck({ pangram: 'website', gptzero: 'off' }, prompt)
    const awaiting = check('body', 'Original', signal.signal)
    expect(prompt.mock.calls[0][0].text).toBe('body')
    signal.abort()
    await expect(awaiting).rejects.toThrow()
    expect(prompt).toHaveBeenLastCalledWith(null)
  })
  it('keeps API and manual checks separate', async () => {
    const fetch = vi.fn(async () => Response.json(base[0]))
    vi.stubGlobal('fetch', fetch)
    try {
      const check = createCheck({ pangram: 'website', gptzero: 'api' }, (p: Prompt | null) =>
        p?.submit(base[1]),
      )
      expect(await check('story', 'Candidate', new AbortController().signal)).toEqual(base)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith(
        '/api/v1/external',
        expect.objectContaining({
          body: JSON.stringify({ text: 'story', provider: 'gptzero', consent: true }),
        }),
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it.each(['better', 'missing', 'ties', 'worse', 'recheck'])(
  'Fix all compares every alternative before commit · %s',
  async (scenario) => {
    const initial = {
      ...sample,
      scan: { mode: 'space' as const, revision: 0, sections: sample.sections, receipt: 'baseline' },
      kept: [],
      edits: 0,
      title: '',
    }
    const g = groupFeatures(sample.text, sample.sections)[0]
    const make = (s: string) => sample.text.slice(0, g.start) + s + sample.text.slice(g.end)
    const option = (replacement: string, after: number) => ({
      replacement,
      comparison: { before: 0.69, after, section: 0 },
      source: 'local',
      explanation: 'test',
    })
    const cache = new SuggestionCache()
    vi.spyOn(cache, 'forPassage').mockImplementation(async (_r, _t, _b, group) =>
      group.id === g.id
        ? { ...option('First.', 0.52), revision: 0, alternatives: [option('Second.', 0.69)] }
        : { replacement: null, revision: 0, source: 'manual', explanation: 'No wording' },
    )
    const external = vi.fn(async (t: string) => {
      if (t === sample.text) return base
      if (scenario === 'missing') return []
      if (scenario === 'ties') return base
      if (scenario === 'worse') return [base[0], result('pangram', 0.9)]
      return [result('gptzero', 0.5), t === make('First.') ? base[1] : result('pangram', 0.5)]
    })
    const commit = vi.fn()
    const fetch = vi.fn(async () =>
      Response.json({
        revision: 1,
        receipt: 'fresh',
        mode: 'space',
        sections: [
          {
            ...sample.sections[0],
            score: scenario === 'recheck' ? 0.71 : 0.69,
            features: [],
            end: make('Second.').length,
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', fetch)
    try {
      const task = fixAll({
        initial,
        revision: 0,
        remote: false,
        signedIn: false,
        cache,
        signal: new AbortController().signal,
        progress: () => {},
        commit,
        checkExternal: external,
      })
      if (scenario === 'missing') await expect(task).rejects.toThrow()
      else {
        await task
        expect(external.mock.calls.map((c) => c[0])).toEqual([
          sample.text,
          make('First.'),
          make('Second.'),
        ])
      }
      if (scenario === 'better') expect(commit.mock.calls[0][0].text).toEqual(make('Second.'))
      else expect(commit).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  },
)
