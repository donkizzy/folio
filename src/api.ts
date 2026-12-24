import type { Group, Mode, Scan } from './review'
export type RewriteProvider = {
  id: string
  label: string
  host: string | null
  model: string
}
export type Status = {
  providers?: import('./comparison').Provider[]
  ready: boolean
  loaded: boolean
  device: string
  publicSpace: boolean
  spaceAccount: boolean
  rewriteHost: string | null
  rewriteModel: string | null
  rewriteProviders?: RewriteProvider[]
}
export type EditOption = {
  replacement: string | null
  explanation: string
  source: string
  comparison?: { before: number; after: number; section: number }
}
export type Suggestion = EditOption & {
  alternatives?: EditOption[]
  checked?: number
  incomplete?: boolean
  unavailable?: boolean
  retry?: boolean
  revision: number
}
export class CheckUnavailable extends Error {}
export async function request<T>(path: string, signal: AbortSignal, body?: object): Promise<T> {
  const res = await fetch('/api/v1/' + path, {
    signal,
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    if (
      path === 'analyze' &&
      body &&
      'mode' in body &&
      body.mode === 'space' &&
      [429, 502, 503, 504].includes(res.status)
    ) {
      throw new CheckUnavailable()
    }
    const error = await res.json().catch(() => ({}))
    throw Error(
      typeof error.detail === 'string'
        ? error.detail
        : 'The review server is unavailable. Please retry.',
    )
  }
  return res.json()
}
export function scan(
  text: string,
  revision: number,
  mode: Mode,
  allowPublic: boolean,
  signal: AbortSignal,
  signedIn = false,
) {
  return request<Scan>('analyze', signal, { text, revision, mode, allowPublic, signedIn })
}

type PreviewInput = {
  text: string
  mode: Mode
  allowPublic: boolean
  signedIn: boolean
  receipt: string
  start: number
  end: number
  section: number
  descriptions: string[]
  remote: boolean
  allowTie?: boolean
  rewriteProvider?: string
}

// The server signs the full draft, detector and section scores in the receipt.
// Identical wording can score differently elsewhere or after another edit.
export class SuggestionCache {
  private entries = new Map<string, { control: AbortController | null; task: Promise<Suggestion> }>()
  cancelPending() {
    for (const [key, entry] of this.entries) {
      if (!entry.control) continue
      entry.control.abort()
      this.entries.delete(key)
    }
  }
  clear() {
    this.cancelPending()
    this.entries.clear()
  }
  forPassage(
    revision: number,
    text: string,
    baseline: Scan,
    group: Group,
    remote: boolean,
    signedIn: boolean,
    retry = false,
    allowTie = false,
    rewriteProvider?: string | null,
  ) {
    if (!baseline.receipt || group.unmapped) return Promise.reject(Error('A current scan is required'))
    return this.load(
      revision,
      {
        text,
        receipt: baseline.receipt,
        mode: baseline.mode,
        allowPublic: baseline.mode === 'space',
        signedIn: baseline.mode === 'space' && signedIn,
        section: group.section,
        start: group.start,
        end: group.end,
        remote,
        ...(allowTie ? { allowTie } : {}),
        ...(remote && rewriteProvider ? { rewriteProvider } : {}),
        descriptions: group.features.slice(0, remote ? 6 : 20).map((f) => f.description),
      },
      baseline.sections[group.section].score,
      retry,
    )
  }
  load(revision: number, input: PreviewInput, score: number, retry = false) {
    const { text, ...context } = input
    const key = JSON.stringify([context, score])
    const cached = this.entries.get(key)
    if (cached && !retry) return cached.task
    const control = new AbortController()
    const timeout = window.setTimeout(() => control.abort(), 300000)
    const task = request<Suggestion>('suggest', control.signal, {
      revision,
      text,
      ...context,
    })
      .then((response) => {
        if (response.revision !== revision) throw Error('Outdated suggestion')
        const others = response.alternatives ?? []
        if (!Array.isArray(others) || others.length > 2 || (others.length && !response.replacement))
          throw Error('Unexpected alternatives')
        if (response.replacement != null) {
          const seen = new Set([text.slice(input.start, input.end)])
          let previous = -1
          for (const option of [response, ...others]) {
            const proof = option.comparison
            if (
              !proof ||
              proof.before !== score ||
              proof.section !== input.section ||
              !Number.isFinite(proof.after) ||
              proof.after < 0 ||
              proof.after < previous ||
              (input.allowTie
                ? proof.after > score
                : Math.round(proof.after * 100) >= Math.round(score * 100)) ||
              option.source !== (input.remote ? 'remote' : 'local') ||
              typeof option.replacement !== 'string' ||
              !option.replacement.trim() ||
              seen.has(option.replacement)
            ) {
              throw Error('Unverified suggestion')
            }
            previous = proof.after
            seen.add(option.replacement)
          }
        }
        return response
      })
      .finally(() => {
        window.clearTimeout(timeout)
        const entry = this.entries.get(key)
        if (entry?.control === control) entry.control = null
      })
    this.entries.set(key, { control, task })
    return task
  }
}
