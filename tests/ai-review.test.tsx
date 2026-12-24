// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import App from '../src/App'
import sample from '../src/example.json'
import { groupFeatures, type Section } from '../src/review'

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
const calls: { path: string; body: any }[] = []
let batchService: ((path: string, body: any) => Response | Promise<Response>) | undefined
let alternatives: unknown
let comparison: unknown
let rejectEdit = false
let unavailable = false
let newScan: ((text: string) => Section[]) | undefined
async function settle(ms = 300) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
async function checkDraft() {
  await click('Recheck')
  expect(host.querySelector<HTMLInputElement>('.quotaOption input')!.checked).toBe(true)
  await click('Allow and check')
  await settle()
}
const remote = () => calls.filter((c) => c.body?.remote)
const requested = (index: number) => {
  const { text, start, end } = remote().at(index)!.body
  return text.slice(start, end)
}
const scans = () => calls.filter((c) => c.path.endsWith('analyze'))
const text = () => host.querySelector('.ProseMirror')?.textContent
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  )
async function click(name: string) {
  const b = button(name)
  expect(b, name).toBeTruthy()
  await act(async () => {
    b!.click()
  })
}
beforeEach(async () => {
  calls.length = 0
  batchService = undefined
  alternatives = undefined
  comparison = { before: 0.69, after: 0.55, section: 0 }
  rejectEdit = false
  newScan = undefined
  unavailable = false
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    const body = options.body ? JSON.parse(String(options.body)) : null
    calls.push({ path, body })
    if (path.endsWith('status'))
      return Response.json({
        ready: false,
        publicSpace: true,
        providers: ['gptzero', 'pangram'],
        spaceAccount: true,
        rewriteHost: 'router.huggingface.co',
        rewriteModel: 'Qwen/test',
      })
    if (batchService) return batchService(path, body)
    if (path.endsWith('suggest'))
      return Response.json({
        revision: body.revision,
        source: body.remote ? 'remote' : 'local',
        explanation: 'Review',
        comparison: rejectEdit ? undefined : comparison,
        alternatives,
        replacement: body.remote && !rejectEdit ? 'Fictional preview.' : null,
      })
    if (unavailable) return Response.json({ detail: 'ZeroGPU quota exceeded' }, { status: 503 })
    return Response.json({
      revision: body.revision,
      mode: 'space',
      receipt: 'scan-' + body.text,
      sections:
        body.text === sample.text
          ? sample.sections
          : (newScan?.(body.text) ?? [
              { ...sample.sections[0], start: 0, end: body.text.length, features: [] },
            ]),
    })
  })
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<App />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('automatically previews after consent and checks the accepted draft once', async () => {
  await click('Recheck')
  await click('Cancel')
  await settle()
  expect(remote()).toHaveLength(0)
  await checkDraft()
  expect(scans()).toHaveLength(1)
  expect(remote()).toHaveLength(1)
  expect(remote()[0].body.receipt).toBe('scan-' + sample.text)
  expect(remote()[0].body.allowPublic).toBe(true)
  expect(host.querySelector('.scoreChange')?.textContent).toMatch(/69%.*55%/)
  expect(text()).toBe(sample.text)
  expect(scans()).toHaveLength(1)
  await click('Local edit')
  await click('AI preview')
  await settle()
  expect(remote()).toHaveLength(1)
  const expected = sample.text.replace(requested(0), 'Fictional preview.')
  await click('Accept change')
  expect(text()).toBe(expected)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(scans()).toHaveLength(2)
  expect(scans()[1].body).toMatchObject({ text: expected, mode: 'space', allowPublic: true })
  expect(host.textContent).toContain('Every passage reviewed')
  await click('Undo')
  expect(text()).toBe(sample.text)
  expect(remote()).toHaveLength(1)
})
it('keeps rejected edits out of the document and permits local review', async () => {
  rejectEdit = true
  await click('Check for suggestions')
  expect(remote()).toHaveLength(0)
  await click('Allow and check')
  await settle()
  expect(remote()).toHaveLength(1)
  expect(button('Accept change')).toBeFalsy()
  expect(text()).toBe(sample.text)
  await click('Local edit')
  expect(scans()).toHaveLength(1)
})

it('hides provider errors, retains accepted text and allows a signed-in retry', async () => {
  await checkDraft()
  unavailable = true
  await click('Accept change')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(host.textContent).not.toMatch(/quota|ZeroGPU/i)
  expect(host.textContent).toContain('Your edit is still in this tab')
  expect(text()).toContain('Fictional preview.')
  expect(scans()[1].body.signedIn).toBe(false)
  await click('Try with my account')
  await click('Cancel')
  expect(scans()).toHaveLength(2)
  await click('Try with my account')
  unavailable = false
  await click('Allow and check')
  expect(scans()[2].body.signedIn).toBe(true)
  expect(text()).toBe(scans()[1].body.text)
  await click('Undo')
  expect(text()).toBe(sample.text)
})

it('allows opting out for the whole draft and enabling once from the first passage', async () => {
  await click('Recheck')
  await act(async () => host.querySelector<HTMLInputElement>('.quotaOption input')!.click())
  await click('Allow and check')
  await settle()
  await click('Next passage')
  await settle()
  expect(remote()).toHaveLength(0)
  await click('Enable AI')
  await click('Enable AI suggestions')
  await settle()
  expect(remote()).toHaveLength(1)
  await click('Next passage')
  await settle()
  expect(remote()).toHaveLength(2)
  await click('Hugging Face')
  await click('Use local suggestions only')
  await click('Next passage')
  await settle()
  expect(remote()).toHaveLength(2)
})
it('skips rapid navigation and caches visited previews without resending for status updates', async () => {
  await checkDraft()
  await click('Next passage')
  await click('Next passage')
  await settle()
  expect(remote()).toHaveLength(2)
  await click('Previous passage')
  await click('Previous passage')
  await settle(20000)
  expect(remote()).toHaveLength(2)
  expect(host.textContent).toContain('AI suggestion')
})
it('advances to the original next open passage even after failed recheck, rank changes and offset shifts', async () => {
  const groups = groupFeatures(sample.text, sample.sections)
  const passage = (index: number) => sample.text.slice(groups[index].start, groups[index].end)
  await checkDraft()
  await click('Next passage')
  await settle()
  expect(requested(-1)).toBe(passage(1))
  newScan = (text) => [
    {
      ...sample.sections[0],
      start: 0,
      end: text.length,
      features: [0, 1, 2].map((idx) => {
        const start = text.indexOf(idx === 1 ? 'Fictional preview.' : passage(idx))
        return {
          ...groups[idx].features[0],
          importance: 10 - idx,
          ranges: [{ start, end: start + 2, activation: 1 }],
        }
      }),
    },
  ]
  unavailable = true
  await click('Accept change')
  await settle()
  expect(remote()).toHaveLength(2)
  expect(host.textContent).toContain('Your edit is still')
  unavailable = false
  await click('Retry check')
  await settle()
  expect(remote()).toHaveLength(3)
  expect(requested(2)).toBe(passage(2))
  expect(host.textContent).toContain('2 left')
  await click('Undo')
  await settle()
  expect(host.querySelector('.quote')?.textContent).toBe(passage(1))
  await click('Redo')
  await settle()
  expect(host.querySelector('.quote')?.textContent).toBe(passage(2))
  expect(remote()).toHaveLength(3)
})
it('does not generate for a reviewed passage or after the draft is replaced', async () => {
  await checkDraft()
  await click('Keep as is')
  await settle()
  expect(remote()).toHaveLength(2)
  await click('Previous passage')
  await settle()
  expect(button('Reopen')).toBeTruthy()
  expect(remote()).toHaveLength(2)
  await click('New draft')
  await click('Replace draft')
  await click('Try the example')
  await settle()
  expect(remote()).toHaveLength(2)
})

it.each([
  undefined,
  { before: 0.69, after: 0.75, section: 0 },
  { before: 0.69, after: 0.69, section: 0 },
  { before: 0.69, after: 0.689, section: 0 },
  { before: 0.69, after: 0.51, section: 1 },
  { before: 0.72, after: 0.51, section: 0 },
])('never displays unverified text or an Accept action for %j', async (proof) => {
  comparison = proof
  await checkDraft()
  expect(text()).toBe(sample.text)
  expect(host.textContent).not.toContain('Fictional preview.')
  expect(button('Accept change')).toBeFalsy()
  expect(host.querySelector('.scoreChange')).toBeNull()
  expect(button('Keep as is')).toBeTruthy()
  expect(button('Edit myself')).toBeTruthy()
})

it('the saved example needs a current scan and permission before previewing', async () => {
  await settle()
  expect(calls.filter((c) => c.path.endsWith('suggest'))).toHaveLength(0)
  expect(button('Check for suggestions')).toBeTruthy()
  expect(button('Accept change')).toBeFalsy()
})
it('removes the score comparison during a manual refinement', async () => {
  await checkDraft()
  await click('Refine edit')
  expect(host.querySelector('.scoreChange')).toBeNull()
  expect(button('Accept change')).toBeFalsy()
  await click('Cancel')
  expect(host.querySelector('.scoreChange')).toBeTruthy()
})

const alternate = (after: number, replacement = 'Another preview.') => ({
  replacement,
  comparison: { before: 0.69, after, section: 0 },
  source: 'remote',
  explanation: 'Check wording',
})
it('preselects the recommendation and accepts a different verified option without regenerating', async () => {
  alternatives = [alternate(0.59), alternate(0.64, 'Last preview.')]
  await checkDraft()
  const choices = host.querySelectorAll<HTMLButtonElement>('.editOptions button')
  expect(choices).toHaveLength(3)
  expect(choices[0].getAttribute('aria-pressed')).toBe('true')
  expect(choices[0].textContent).toContain('Recommended')
  expect(host.querySelector('.quote:last-child')?.textContent).toBe('Fictional preview.')
  await act(async () => choices[1].click())
  expect(host.querySelector('.scoreChange')?.textContent).toContain('59%')
  expect(host.querySelector('.quote:last-child')?.textContent).toBe('Another preview.')
  await click('Refine edit')
  expect(host.querySelector('textarea')?.value).toBe('Another preview.')
  await click('Cancel')
  expect(remote()).toHaveLength(1)
  await click('Accept change')
  await settle()
  expect(scans()[1].body.text).toBe(sample.text.replace(requested(0), 'Another preview.'))
  await click('Undo')
  expect(text()).toBe(sample.text)
})
it.each([0.3, 0.69, 0.8])(
  'rejects incorrectly ranked or unverified alternatives at %s',
  async (score) => {
    alternatives = [alternate(score)]
    await checkDraft()
    expect(button('Accept change')).toBeFalsy()
    expect(host.querySelector('.editOptions')).toBeNull()
    expect(host.textContent).not.toContain('Another preview.')
  },
)

it('explains the tie breaker when two revisions share the lowest score', async () => {
  alternatives = [alternate(0.55)]
  await checkDraft()
  expect(host.textContent).toContain('The lowest scores tied')
  expect(host.querySelector('.editOptions button')?.getAttribute('aria-pressed')).toBe('true')
  expect(remote()).toHaveLength(1)
})

// Each change shifts the following sentence. The second candidate is only
// valid with the fresh receipt and score obtained after the first edit.
const originalBody = 'We left in order to arrive early. We rode in order to save time.'
const firstBody = 'We left to arrive early. We rode in order to save time.'
const finalBody = 'We left to arrive early. We rode to save time.'
function batchResponse(path: string, body: any) {
  const draft: string = body.text
  const applied = draft.split('in order to').length === 3 ? 0 : draft === firstBody ? 1 : 2
  const score = [0.79, 0.53, 0.27][applied]
  if (path.endsWith('suggest')) {
    const passage = draft.slice(body.start, body.end)
    return Response.json({
      revision: body.revision,
      source: body.remote ? 'remote' : 'local',
      explanation: '',
      replacement: passage.replace('in order to', 'to'),
      comparison: { before: score, after: applied === 0 ? 0.53 : 0.27, section: 0 },
      alternatives: [
        {
          ...alternate(0.59, 'Less suitable.'),
          source: body.remote ? 'remote' : 'local',
          comparison: { before: score, after: applied === 0 ? 0.59 : 0.36, section: 0 },
        },
      ],
    })
  }
  const ranges = Array.from((draft as string).matchAll(/in order to/g), (m) => ({
    start: m.index!,
    end: m.index! + 11,
    activation: 1,
  }))
  return Response.json({
    revision: body.revision,
    mode: body.mode,
    receipt: 'receipt-' + draft,
    sections: [
      {
        ...sample.sections[0],
        start: 0,
        end: draft.length,
        score,
        features: ranges.length ? [{ ...sample.sections[0].features[1], ranges }] : [],
      },
    ],
  })
}
async function prepareBatch(local = false) {
  batchService = batchResponse
  await click('Use my text')
  await act(async () => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => originalBody } })
    host.querySelector('.ProseMirror')!.dispatchEvent(event)
  })
  expect(text()).toBe(originalBody)
  expect(button('Fix all')).toBeFalsy()
  await click('Check draft')
  if (local) await act(async () => host.querySelector<HTMLInputElement>('.quotaOption input')!.click())
  await click('Allow and check')
  await settle()
}
it.each([false, true])(
  'runs sequential Fix all with fresh comparisons and one undo/redo, local wording %s',
  async (local) => {
    await prepareBatch(local)
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.editOptions button')[1].click())
    await click('Fix all')
    await settle()
    expect(text()).toBe(finalBody)
    expect(calls.filter((c) => c.body).map((c) => c.path.split('/').pop())).toEqual([
      'analyze',
      'suggest',
      'analyze',
      'suggest',
      'analyze',
    ])
    expect(scans().map((s) => s.body.text)).toEqual([originalBody, firstBody, finalBody])
    expect(calls.filter((c) => c.path.endsWith('suggest')).map((c) => c.body.receipt)).toEqual([
      'receipt-' + originalBody,
      'receipt-' + firstBody,
    ])
    expect(remote()).toHaveLength(local ? 0 : 2)
    expect(host.textContent).toContain('2 changes applied')
    expect(host.textContent).toContain('Every passage reviewed')
    expect(host.querySelector('.ai strong')?.textContent).toBe('27%')
    await click('Undo all')
    await settle()
    expect(text()).toBe(originalBody)
    expect(host.querySelector('.ai strong')?.textContent).toBe('79%')
    expect(host.textContent).toContain('2 left')
    expect(button('Undo all')).toBeFalsy()
    await click('Redo')
    expect(text()).toBe(finalBody)
    expect(scans()).toHaveLength(3)
    expect(button('Undo all')).toBeTruthy()
  },
)

it('stops on failed recheck, retains verified work, hides provider errors and allows undo', async () => {
  await prepareBatch()
  batchService = (path, b) =>
    b.text === finalBody
      ? Response.json({ detail: 'provider quota exceeded' }, { status: 503 })
      : batchResponse(path, b)
  await click('Fix all')
  await settle(3000)
  expect(text()).toBe(firstBody)
  expect(host.textContent).toContain('Fix all stopped')
  expect(host.textContent).not.toMatch(/quota/i)
  expect(host.querySelector('.ai strong')?.textContent).toBe('53%')
  expect(remote()).toHaveLength(2)
  await click('Undo all')
  expect(text()).toBe(originalBody)
})

it.each(['Stop', 'Undo all'])('ignores late recheck responses after %s during a run', async (action) => {
  await prepareBatch()
  let release!: (response: Response) => void
  const delayed = new Promise<Response>((resolve) => {
    release = resolve
  })
  batchService = (path, b) => (b.text === finalBody ? delayed : batchResponse(path, b))
  await click('Fix all')
  expect(text()).toBe(firstBody)
  expect(host.textContent).toContain('Rechecking the revised draft')
  expect(host.querySelector('nav')?.hasAttribute('inert')).toBe(true)
  await click(action)
  await act(async () => release(batchResponse('analyze', scans().at(-1)!.body)))
  await settle(3000)
  expect(text()).toBe(action === 'Stop' ? firstBody : originalBody)
  expect(scans()).toHaveLength(3)
  expect(remote()).toHaveLength(2)
  if (action === 'Stop') {
    await click('Undo all')
    expect(text()).toBe(originalBody)
  }
})

it('preserves earlier manual decisions and skips rechecks that fail to lower the displayed score', async () => {
  await prepareBatch()
  await click('Keep as is')
  await settle()
  batchService = async (path, b) => {
    const data = await batchResponse(path, b).json()
    data.sections[0].score = 0.789
    return Response.json(data)
  }
  await click('Fix all')
  await settle()
  expect(text()).toBe(originalBody)
  expect(host.textContent).toContain('0 changes applied')
  expect(host.textContent).toContain('1 left')
  expect(button('Undo all')).toBeFalsy()
  await click('Undo')
  expect(host.textContent).toContain('2 left')
})

it('passes an unfixable passage, fixes a later one and leaves the first open without looping', async () => {
  await prepareBatch()
  await click('Next passage')
  batchService = (path, b) =>
    path.endsWith('suggest') && b.start > 0
      ? Response.json({
          revision: b.revision,
          replacement: null,
          source: 'manual',
          retry: true,
          explanation: 'No change.',
        })
      : batchResponse(path, b)
  await settle()
  await click('Fix all')
  await settle(5000)
  expect(text()).toBe(firstBody)
  expect(remote()).toHaveLength(2)
  expect(scans()).toHaveLength(2)
  expect(host.textContent).toContain('1 left')
  expect(host.textContent).toContain('1 change applied')
  batchService = batchResponse
  await click('Fix all')
  expect(text()).toBe(finalBody)
  await click('Undo all')
  expect(text()).toBe(firstBody)
  await click('Undo all')
  expect(text()).toBe(originalBody)
})

it('stops sending passages on a service outage instead of treating it as an editing decision', async () => {
  await prepareBatch()
  await click('Next passage')
  batchService = (_, b) =>
    Response.json({
      revision: b.revision,
      replacement: null,
      unavailable: true,
      source: 'manual',
      retry: true,
      explanation: 'Offline',
    })
  await click('Fix all')
  await settle(1000)
  expect(host.textContent).toContain('Fix all stopped')
  expect(text()).toBe(originalBody)
  expect(button('Undo all')).toBeFalsy()
  expect(scans()).toHaveLength(1)
  expect(remote()).toHaveLength(2)
})

it('keeps a writer’s decision when a different signal appears on the same words mid-run', async () => {
  await prepareBatch()
  await click('Next passage')
  await click('Keep as is')
  await settle()
  batchService = async (path, b) => {
    const result = await batchResponse(path, b).json()
    if (b.text === firstBody && result.sections) result.sections[0].features[0].id = 'new-signal'
    return Response.json(result)
  }
  await click('Fix all')
  await settle()
  expect(text()).toBe(firstBody)
  expect(scans()).toHaveLength(2)
  expect(host.textContent).toContain('1 left')
  await click('Undo all')
  expect(text()).toBe(originalBody)
  expect(host.textContent).toContain('1 left')
  await click('Next passage')
  expect(button('Reopen')).toBeTruthy()
})

async function selectDetector(name: string, mode: string) {
  const toggle = host.querySelector<HTMLButtonElement>('.detectorToggle')!
  if (toggle.getAttribute('aria-expanded') !== 'true') await act(async () => toggle.click())
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="' + name + ' checks"]')!
  await act(async () => {
    select.value = mode
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function enterResult(ai: number) {
  const values = ['5.0b', 'AI', String(ai), '0', String(100 - ai)]
  const fields = Array.from(host.querySelectorAll<HTMLInputElement>('dialog .checkFields input'))
  expect(fields).toHaveLength(5)
  expect(button('Use result')?.disabled).toBe(true)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  for (const [i, input] of fields.entries())
    await act(async () => {
      set.call(input, values[i])
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await click('Use result')
}
it('requests exact website readings and resets selection on replacing the draft', async () => {
  await prepareBatch(true)
  await selectDetector('GPTZero', 'website')
  await click('Fix all')
  const candidate = () => host.querySelector<HTMLTextAreaElement>('dialog .checkBody')?.value
  expect(candidate()).toEqual(originalBody)
  await enterResult(90)
  expect(candidate()).toEqual(firstBody)
  await enterResult(70)
  expect(candidate()).toContain('Less suitable.')
  await enterResult(99)
  expect(text()).toBe(firstBody)
  expect(candidate()).toBe(finalBody)
  expect(host.querySelector('.comparisonTable')?.textContent).toContain('70%')
  await act(async () => host.querySelector<HTMLButtonElement>('dialog .actions button')!.click())
  expect(text()).toBe(firstBody)
  expect(calls.some((c) => c.path.endsWith('external'))).toBe(false)
  await click('Undo all')
  expect(text()).toBe(originalBody)
  await click('New draft')
  await click('Replace draft')
  await click('Try the example')
  expect(host.querySelector('.comparisonTable')).toBeNull()
  expect(host.querySelector('.detectorToggle')?.textContent).toContain('1 selected')
})

it('asks before sending external API checks and never falls back on provider failure', async () => {
  await prepareBatch(true)
  await selectDetector('GPTZero', 'api')
  await selectDetector('Pangram', 'api')
  const checks = () => calls.filter((c) => c.path.endsWith('external'))
  batchService = (path, body) => {
    if (!path.endsWith('external')) return batchResponse(path, body)
    if (body.provider === 'pangram') return Response.json({ detail: 'secret' }, { status: 503 })
    return Response.json({
      provider: 'gptzero',
      version: '5',
      ai: 0.9,
      middle: 0,
      human: 0.1,
      label: 'AI',
    })
  }
  await click('Fix all')
  expect(checks()).toHaveLength(0)
  expect(host.querySelector('dialog')?.textContent).toContain('GPTZero and Pangram')
  await click('Cancel')
  expect(checks()).toHaveLength(0)
  await click('Fix all')
  await click('Allow and run')
  expect(checks().map((c) => c.body)).toEqual(
    ['gptzero', 'pangram'].map((provider) => ({ provider, text: originalBody, consent: true })),
  )
  expect(text()).toBe(originalBody)
  expect(host.textContent).toContain('Pangram check unavailable')
  expect(host.textContent).not.toContain('secret')
  expect(button('Undo all')).toBeFalsy()
})

it('allows switching between configured DeepSeek and Qwen AI editors', async () => {
  const prevFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path.endsWith('status')) {
      return Response.json({
        ready: false,
        publicSpace: true,
        providers: [],
        spaceAccount: false,
        rewriteHost: 'api.deepseek.com',
        rewriteModel: 'deepseek-chat',
        rewriteProviders: [
          { id: 'deepseek', label: 'DeepSeek', host: 'api.deepseek.com', model: 'deepseek-chat' },
          {
            id: 'qwen',
            label: 'Qwen',
            host: 'dashscope-intl.aliyuncs.com',
            model: 'qwen-plus',
          },
        ],
      })
    }
    return prevFetch(path, options)
  })
  // Trigger fresh status poll
  await act(async () => {
    await vi.advanceTimersByTimeAsync(18000)
  })
  await checkDraft()
  expect(remote().at(-1)?.body.rewriteProvider).toBe('deepseek')

  await click('Hugging Face')
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="AI editing model"]')!
  expect(select).toBeTruthy()
  await act(async () => {
    select.value = 'qwen'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await click('Close')
  await settle()
  expect(remote().at(-1)?.body.rewriteProvider).toBe('qwen')
})
