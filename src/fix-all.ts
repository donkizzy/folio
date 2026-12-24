import { scan, type SuggestionCache } from './api'
import { compare, type Check, type Entry, type Reading } from './comparison'
import {
  afterEdit,
  groupFeatures,
  isKept,
  queueAfterEdit,
  resumeReview,
  type Draft,
  type Scan,
} from './review'

export type FixProgress = {
  stage: 'comparing' | 'rechecking' | 'external'
  applied: number
  attempted: number
  group: string
  passage: string
}

type Input = {
  checkExternal?: Check
  record?: (entry: Entry) => void
  initial: Draft
  revision: number
  cache: SuggestionCache
  remote: boolean
  signedIn: boolean
  rewriteProvider?: string | null
  signal: AbortSignal
  progress: (state: FixProgress) => void
  commit: (draft: Draft, revision: number) => void
}

// Recheck the candidate independently. A changed split or detector makes the
// two scores incomparable. External checks can justify a tie, never an increase.
function confirmed(before: Scan, after: Scan, section: number, shift: number, allowTie: boolean) {
  return (
    before.sections.length === after.sections.length &&
    before.sections.every((old, i) => {
      const fresh = after.sections[i]
      return (
        fresh.model === old.model &&
        fresh.tau === old.tau &&
        fresh.start === old.start + (i > section ? shift : 0) &&
        fresh.end === old.end + (i >= section ? shift : 0) &&
        (i === section && !allowTie
          ? Math.round(100 * fresh.score) < Math.round(100 * old.score)
          : fresh.score <= old.score)
      )
    })
  )
}

export async function fixAll({
  initial,
  checkExternal,
  record,
  revision,
  cache,
  remote,
  signedIn,
  rewriteProvider,
  signal,
  progress,
  commit,
}: Input) {
  let draft = initial
  let prior: Reading[] | undefined
  let applied = 0
  let attempted = 0
  // Protect earlier "Keep as is" choices even if the detector changes its
  // feature description or merges sentences during this run.
  if (!initial.scan?.receipt) throw Error('A current scan is required')
  const { mode } = initial.scan
  const manual = initial.kept.filter((k) => !k.edited)
  let groups = groupFeatures(initial.text, initial.scan.sections)
  let protectedRanges = groups
    .filter((g) => !g.unmapped && isKept(g, manual, mode))
    .map(({ start, end }) => ({ start, end }))
  // Track skipped occurrences independently, including identical sentences.
  // Move their anchors as earlier edits change the offsets on the next scan.
  let skipped: { start: number; end: number; signature: string }[] = []
  while (draft.scan?.receipt) {
    signal.throwIfAborted()
    const { text, scan: baseline } = draft
    const open = groups.filter((g) => !isKept(g, draft.kept, baseline.mode))
    const eligible = open.filter(
      (g) =>
        !g.unmapped &&
        !protectedRanges.some((k) => g.start < k.end && g.end > k.start) &&
        (checkExternal || Math.round(baseline.sections[g.section].score * 100) > 0) &&
        !skipped.some((s) => s.start === g.start && s.end === g.end && s.signature === g.signature),
    )
    const g = eligible.find((g) => g.id === draft.cursor) ?? eligible[0]
    if (!g) return { remaining: open.length, next: open[0]?.id }
    const info = { group: g.id, attempted: ++attempted, applied, passage: text.slice(g.start, g.end) }
    progress({ ...info, stage: 'comparing' })
    const proposal = await cache.forPassage(
      revision,
      text,
      baseline,
      g,
      remote,
      signedIn,
      false,
      !!checkExternal,
      rewriteProvider,
    )
    signal.throwIfAborted()
    if (proposal.unavailable) throw Error('Suggestion service unavailable')
    const { start, end, signature } = g
    skipped.push({ start, end, signature })
    const base = {
      passage: info.passage,
      section: g.section,
      before: baseline.sections[g.section].score,
    }
    if (!proposal.replacement) {
      record?.({ ...base, prior: [], readings: [], reason: proposal.explanation })
      continue
    }

    // Compare each alternative with this exact baseline. Never combine unlike percentages.
    const options = checkExternal ? [proposal, ...(proposal.alternatives ?? [])] : [proposal]
    let chosen: { entry: Entry; updated: string; replacement: string; wins: number } | undefined
    for (const option of options) {
      const replacement = option.replacement
      if (!replacement || !option.comparison) throw Error('Missing candidate proof')
      const updated = text.slice(0, start) + replacement + text.slice(end)
      let readings: Reading[] = []
      let wins = 1
      if (checkExternal) {
        progress({ ...info, stage: 'external' })
        prior ??= await checkExternal(text, 'Original', signal)
        signal.throwIfAborted()
        readings = await checkExternal(updated, 'Candidate', signal)
        signal.throwIfAborted()
        wins = compare(prior, readings)
      }
      const entry = {
        ...base,
        replacement,
        prior: prior ?? [],
        readings,
        after: option.comparison.after,
        quality: remote
          ? 'AI review · meaning and voice checked'
          : 'Local review · approved phrase substitution',
        reason: '',
      }
      if (wins <= 0) {
        record?.({
          ...entry,
          reason: wins < 0 ? 'Kept · external score worsened' : 'Kept · no external improvement',
        })
      } else if (!chosen || wins > chosen.wins) {
        if (chosen) record?.({ ...chosen.entry, reason: 'Another edit improved more detectors' })
        chosen = { entry, updated, replacement, wins }
      } else {
        record?.({ ...entry, reason: 'Another edit ranked higher' })
      }
    }
    if (!chosen) continue
    const { updated, replacement, entry } = chosen
    const shift = updated.length - text.length
    progress({ ...info, stage: 'rechecking' })
    const check = AbortSignal.any([
      signal,
      AbortSignal.timeout(baseline.mode === 'space' ? 195000 : 300000),
    ])
    const fresh = await scan(
      updated,
      revision + 1,
      baseline.mode,
      baseline.mode === 'space',
      check,
      baseline.mode === 'space' && signedIn,
    )
    signal.throwIfAborted()
    check.throwIfAborted()
    if (!fresh.receipt || fresh.revision !== revision + 1 || fresh.mode !== baseline.mode) {
      throw Error('Incomplete recheck')
    }
    const nextGroups = groupFeatures(updated, fresh.sections)
    entry.after = fresh.sections[g.section]?.score
    if (!confirmed(baseline, fresh, g.section, shift, !!checkExternal)) {
      record?.({ ...entry, reason: 'Kept · DetectorScope recheck failed' })
      continue
    }
    if (checkExternal) prior = entry.readings
    record?.({ ...entry, reason: 'Applied' })
    const edited = afterEdit(draft, updated)
    edited.resume = queueAfterEdit(groups, g, replacement, baseline.mode)
    groups = nextGroups
    const { kept, next } = resumeReview(edited, groups, baseline.mode)
    draft = { ...edited, edits: draft.edits + 1, scan: fresh, kept, resume: undefined, cursor: next?.id }
    protectedRanges = protectedRanges.map((k) =>
      k.start >= end ? { ...k, start: k.start + shift, end: k.end + shift } : k,
    )
    skipped = skipped
      .filter((s) => s.end <= start || s.start >= end)
      .map((s) => (s.start >= end ? { ...s, start: s.start + shift, end: s.end + shift } : s))
    // A tied DetectorScope score is permitted only after external improvement.
    // Do not rewrite the same passage again if its highlights change.
    if (checkExternal) protectedRanges.push({ start, end: start + replacement.length })
    applied++
    commit(draft, ++revision)
  }
  throw Error('A current scan is required')
}
