import { request } from './api'

export const names = { gptzero: 'GPTZero', pangram: 'Pangram' }
export type Provider = keyof typeof names
export const providers = Object.keys(names) as Provider[]
export type Selection = Record<Provider, 'off' | 'website' | 'api'>
export const disabled: Selection = { gptzero: 'off', pangram: 'off' }

export type Reading = {
  provider: Provider
  version: string
  label: string
  confidence?: string | null
  ai: number
  middle: number
  human: number
}
export type Check = (
  text: string,
  phase: 'Original' | 'Candidate',
  signal: AbortSignal,
) => Promise<Reading[]>
export type Entry = {
  passage: string
  replacement?: string
  section: number
  before: number
  after?: number
  prior: Reading[]
  readings: Reading[]
  quality?: string
  reason: string
}
export class ComparisonError extends Error {}
export function validate(r: Reading, provider: Provider) {
  if (
    !r ||
    r.provider !== provider ||
    !r.version?.trim() ||
    !r.label?.trim() ||
    ![r.ai, r.middle, r.human].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ||
    Math.abs(r.ai + r.middle + r.human - 1) > 0.01001
  )
    throw new ComparisonError(names[provider] + ' returned an incomplete result.')
  return r
}

export type Prompt = {
  provider: Provider
  text: string
  phase: 'Original' | 'Candidate'
  submit: (r: Reading) => void
}
export function createCheck(selection: Selection, prompt: (p: Prompt | null) => void): Check {
  return async (text, phase, signal) => {
    const results: Reading[] = []
    for (const provider of providers) {
      const mode = selection[provider]
      if (mode === 'off') continue
      signal.throwIfAborted()
      let result: Reading
      if (mode === 'api') {
        try {
          result = await request<Reading>(
            'external',
            AbortSignal.any([signal, AbortSignal.timeout(65000)]),
            { text, provider, consent: true },
          )
        } catch {
          throw new ComparisonError(names[provider] + ' check unavailable. Check access and quota.')
        }
      } else {
        result = await new Promise<Reading>((resolve, reject) => {
          const stop = () => {
            prompt(null)
            reject(signal.reason)
          }
          signal.addEventListener('abort', stop, { once: true })
          prompt({
            provider,
            text,
            phase,
            submit: (reading) => {
              signal.removeEventListener('abort', stop)
              prompt(null)
              resolve(reading)
            },
          })
        })
      }
      signal.throwIfAborted()
      results.push(validate(result, provider))
    }
    return results
  }
}

export const percent = (v: number) => Math.round(v * 100)
export function compare(prior: Reading[], next: Reading[]) {
  if (
    !prior.length ||
    prior.length !== next.length ||
    new Set(prior.map((r) => r.provider)).size !== prior.length
  )
    throw new ComparisonError('Detector results are incomplete.')
  let improved = 0
  for (const old of prior) {
    const fresh = next.find((r) => r.provider === old.provider)
    if (!fresh || fresh.version !== old.version)
      throw new ComparisonError(names[old.provider] + ' version changed or result missing.')
    validate(old, old.provider)
    validate(fresh, old.provider)
    const ai = percent(old.ai) - percent(fresh.ai)
    const human = percent(fresh.human) - percent(old.human)
    if (ai < 0 || human < 0) improved = -1
    if (improved >= 0 && (ai > 0 || human > 0)) improved++
  }
  return improved
}

export function describe(r: Reading) {
  const kind = r.provider === 'pangram' ? 'coverage' : 'class probabilities'
  const mid = r.provider === 'pangram' ? 'assisted' : 'mixed'
  return (
    names[r.provider] +
    ' ' +
    r.version +
    ' · ' +
    r.label +
    (r.confidence ? ' (' + r.confidence + ' confidence)' : '') +
    ' · ' +
    kind +
    ' · ' +
    percent(r.ai) +
    '% AI, ' +
    percent(r.middle) +
    '% ' +
    mid +
    ', ' +
    percent(r.human) +
    '% human'
  )
}

export function describeEntry(e: Entry) {
  return [
    e.reason,
    e.passage,
    ...(e.quality ? [e.quality] : []),
    ...(e.replacement ? ['→ ' + e.replacement] : []),
    'DetectorScope · section ' +
      (e.section + 1) +
      ' · ' +
      percent(e.before) +
      '% AI' +
      (e.after == null ? '' : ' → ' + percent(e.after) + '% AI'),
    ...e.prior.map((r) => 'Before · ' + describe(r)),
    ...e.readings.map((r) => 'Candidate · ' + describe(r)),
  ].join('\n')
}
