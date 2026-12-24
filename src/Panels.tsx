import { useEffect, useState, useRef } from 'react'
import type { ReactNode } from 'react'
import { diffWordsWithSpace } from 'diff'
import {
  ChevronLeft,
  ChevronRight,
  Info,
  Check,
  PenLine,
  ArrowRight,
  ChevronDown,
  X,
  CircleCheck,
  LoaderCircle,
  ExternalLink,
  ScanText,
  ListFilter,
  WandSparkles,
  ShieldCheck,
} from 'lucide-react'
import { label } from './review'
import type { Section, Group, Feature, Scan } from './review'
import type { SuggestionCache, Suggestion } from './api'

export function Modal({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="dialogbody">
        <div className="row">
          <h2>{title}</h2>
          <span className="grow" />
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

function Gauge({ score }: { score: number | undefined }) {
  const ai = score == null ? null : Math.round(score * 100)
  return (
    <div className="gauge">
      <div className="human">
        <strong>{ai == null ? '—' : 100 - ai + '%'}</strong>
        <span>
          <i />
          Human
        </span>
      </div>
      <svg width="146" viewBox="0 0 156 89" role="img" aria-label="Human and AI model scores">
        {Array.from({ length: 48 }, (_, i) => (
          <path
            key={i}
            d="M8 78H23"
            transform={'rotate(' + ((i + 0.5) * 180) / 48 + ' 78 78)'}
            strokeWidth="3.05"
            stroke={ai == null ? '#dee4dd' : i < 24 ? '#227965' : '#d58a36'}
          />
        ))}
        {ai != null && (
          <g transform={'rotate(' + (180 * ai) / 100 + ' 78 78)'}>
            <path fill="#1b3a34" d="M26 78 78 74 78 82Z" />
            <circle cx="78" cy="78" r="5" fill="#1b3a34" />
          </g>
        )}
      </svg>
      <div className="ai">
        <strong>{ai == null ? '—' : ai + '%'}</strong>
        <span>
          <i />
          AI
        </span>
      </div>
    </div>
  )
}
function FeatureList({ features }: { features: Feature[] }) {
  return (
    <ul className="evidence">
      {features.map((f) => (
        <li key={f.id}>
          <div>
            <span className={f.importance > 0 ? 'ai' : 'human'}>
              {f.importance > 0 ? 'AI +' : 'Human '}
              {Math.abs(f.importance) < 0.001 ? '≈0' : f.importance.toFixed(3)}
            </span>{' '}
            · {f.id}
            {f.fidelity != null ? ' · Fit ' + f.fidelity.toFixed(2) : ''}
          </div>
          {f.description}
        </li>
      ))}
    </ul>
  )
}
export function Scores({
  sections,
  index,
  setIndex,
  sample,
  busy,
}: {
  sections: Section[]
  index: number
  setIndex: (i: number) => void
  sample: boolean
  busy: boolean
}) {
  const [details, show] = useState(false),
    s = sections[index]
  return (
    <section className="card scores">
      <div className="row">
        <h2>Writing signals</h2>
        <button className="icon small" aria-label="How to read the scores" onClick={() => show(true)}>
          <Info />
        </button>
        <span className="grow" />
        {sections.length > 1 ? (
          <select aria-label="Scored section" value={index} onChange={(e) => setIndex(+e.target.value)}>
            {sections.map((_, i) => (
              <option key={i} value={i}>
                Section {i + 1} of {sections.length}
              </option>
            ))}
          </select>
        ) : (
          <span className="tiny">
            {busy ? 'Checking…' : sample ? 'Sample scan' : s ? 'Latest scan' : 'Awaiting scan'}
          </span>
        )}
      </div>
      <Gauge score={s?.score} />
      <div className="caption">
        Model scores for {sections.length > 1 ? 'this section' : 'the draft'}. These don’t measure how
        many words a person or AI wrote.
      </div>
      {s && (
        <button className="link evidenceBtn" onClick={() => show(true)}>
          <ListFilter /> View model evidence <ChevronRight />
        </button>
      )}
      {details && (
        <Modal title="Understanding the scores" close={() => show(false)}>
          <p>
            DetectorScope estimates how closely the text resembles its examples of AI writing. The human
            score is 100% minus the AI score. Both can be wrong. They cannot establish authorship or
            identify what fraction of a draft was generated.
          </p>
          {sample && (
            <p>
              The sample uses a saved result from the authors’ public demo. Recheck to run a new scan.
            </p>
          )}
          {s && (
            <>
              <p>
                FT-SAE · Explanation cutoff {s.tau}{' '}
                {s.tokenCount != null && ' · ' + s.tokenCount + ' tokens'}{' '}
                {s.logit != null && ' · Logit ' + s.logit.toFixed(3) + ' · Bias ' + s.bias?.toFixed(3)}
              </p>
              <p>
                Each feature shifts the raw score once at its strongest location. Fit measures how well a
                description predicted the feature in research examples. An individual phrase can occur in
                either kind of writing.
              </p>
              {sections.length > 1 && (
                <p>
                  The model checked these sections independently. Select a section in Writing signals to
                  see its evidence.
                </p>
              )}
              <h3>All {s.features.length} signals</h3>
              <FeatureList features={s.features} />
            </>
          )}
          <a href="https://huggingface.co/liamdugan/detector-scope" target="_blank" rel="noreferrer">
            Model documentation <ExternalLink size={14} />
          </a>
        </Modal>
      )}
    </section>
  )
}

type ReviewProps = {
  group: Group | null
  text: string
  revision: number
  total: number
  remaining: number
  position: number
  kept: boolean
  change: (text: string) => void
  keep: () => void
  step: (dir: number) => void
  available: boolean
  automatic: boolean
  rewriteProvider?: string | null
  baseline: Scan
  permitted: boolean
  signedIn: boolean
  recheck: () => void
  cache: SuggestionCache
  enable: () => void
  fixAll?: () => void
  paused: boolean
  edited: boolean
  onExport: () => void
  edits: number
}
export function Review({
  group: g,
  text,
  revision,
  total,
  remaining,
  position,
  kept,
  change,
  keep,
  step,
  available,
  automatic,
  rewriteProvider,
  baseline,
  permitted,
  signedIn,
  recheck,
  cache,
  enable,
  fixAll,
  paused,
  edited,
  onExport,
  edits,
}: ReviewProps) {
  const [preview, show] = useState<{ result: Suggestion; remote: boolean } | null>(null)
  const [choice, selectOption] = useState(0)
  const [attempt, retry] = useState(0)
  const waiting = paused && attempt === 0
  const force = useRef(false)
  const [custom, edit] = useState<string | null>(null)
  const [preferLocal, setLocal] = useState(false)
  const remote = automatic && !preferLocal
  const passage = g && !g.unmapped ? text.slice(g.start, g.end) : ''
  const receipt = permitted ? baseline.receipt : undefined
  useEffect(() => {
    show(null)
    selectOption(0)
    if (waiting || !receipt || !g || !passage || kept) return
    let stale = false
    const timer = window.setTimeout(() => {
      const refresh = force.current
      force.current = false
      cache
        .forPassage(revision, text, baseline, g, remote, signedIn, refresh, false, rewriteProvider)
        .then((result) => {
          if (!stale) show({ result, remote })
        })
        .catch(() => {
          if (!stale)
            show({
              remote,
              result: {
                source: 'manual',
                revision,
                replacement: null,
                retry: true,
                explanation: 'We couldn’t verify this edit yet. Your draft is unchanged.',
              },
            })
        })
    }, 250)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [
    cache,
    g,
    attempt,
    kept,
    passage,
    remote,
    revision,
    text,
    baseline,
    permitted,
    signedIn,
    rewriteProvider,
    receipt,
    waiting,
  ])
  const batch = receipt && preview?.remote === remote ? preview.result : null
  const options = batch?.replacement ? [batch, ...(batch.alternatives ?? [])] : []
  const tied = options.length > 1 && options[0].comparison?.after === options[1].comparison?.after
  const proposal = options[choice] ?? batch
  const comparison = proposal?.comparison
  const target = custom ?? proposal?.replacement
  const diff = target ? diffWordsWithSpace(passage, target) : []
  const hasChange = target != null && target !== passage && !!target.trim()
  return (
    <section className="card review">
      <div className="row">
        <h2>{!remaining ? 'Review complete' : 'Review'}</h2>
        <span className="grow" />
        {fixAll && custom == null && (
          <button
            className="fixAll"
            onClick={fixAll}
            title="Apply the best verified edit for each open passage and recheck after each change"
          >
            <WandSparkles /> Fix all
          </button>
        )}
        <span role="status" className="badge">
          {remaining ? remaining + ' left' : 'All reviewed'}
        </span>
      </div>
      <div className="progress" aria-label={total - remaining + ' of ' + total + ' reviewed'}>
        <div style={{ width: (total ? (100 * (total - remaining)) / total : 100) + '%' }} />
      </div>
      {!remaining && !g && (
        <div className="finished">
          <CircleCheck />
          <h3>Every passage reviewed</h3>
          <p>
            {total
              ? 'You can revisit your decisions or continue writing.'
              : 'The latest check found no remaining highlights.'}
            {edits > 0 && (edits === 1 ? ' 1 edit applied.' : ' ' + edits + ' edits applied.')}
          </p>
          <button className="primary" onClick={onExport}>
            Export draft <ArrowRight />
          </button>
          {total > 0 && (
            <button className="link" onClick={() => step(1)}>
              Revisit highlights
            </button>
          )}
        </div>
      )}
      {g && (
        <>
          <div className="row nav">
            <span className="kicker">
              {kept ? (edited ? 'Edited' : 'Kept') : 'Passage'} {position + 1} of {total}
            </span>
            <span className="grow" />
            <button
              className="icon"
              aria-label="Previous passage"
              disabled={total === 1 && !kept}
              onClick={() => step(-1)}
            >
              <ChevronLeft />
            </button>
            <button
              className="icon"
              aria-label="Next passage"
              disabled={total === 1 && !kept}
              onClick={() => step(1)}
            >
              <ChevronRight />
            </button>
          </div>
          <div className="row editTitle">
            <h3>{label(g)}</h3>
            <span className="grow" />
            {!kept && passage && custom == null && available && receipt && (
              <button
                className="aiEdit"
                onClick={() => {
                  if (!automatic) {
                    setLocal(false)
                    enable()
                  } else setLocal(!preferLocal)
                }}
              >
                <WandSparkles />
                {remote ? 'Local edit' : automatic ? 'AI preview' : 'Enable AI'}
              </button>
            )}
          </div>
          {g.unmapped ? (
            <p>
              This signal has no selectable words. Review the evidence for this section and mark it
              reviewed when ready.
            </p>
          ) : kept ? (
            <p>
              {edited ? 'You edited this passage.' : 'You kept this passage.'} Reopen it to review again.
            </p>
          ) : custom != null ? (
            <p>Your version will be checked after you apply it.</p>
          ) : !receipt ? (
            <div className="startPreview">
              <p>Check the draft to compare edits or use Fix all.</p>
              <button className="link" onClick={recheck}>
                <ScanText />
                Check for suggestions
              </button>
            </div>
          ) : waiting ? (
            <button
              className="link"
              onClick={() => {
                force.current = true
                retry(attempt + 1)
              }}
            >
              Check for suggestions
            </button>
          ) : proposal ? (
            <>
              {options.length > 1 && (
                <div role="group" aria-label="Verified edits" className="editOptions">
                  {options.map((option, index) => (
                    <button
                      key={index}
                      type="button"
                      aria-pressed={choice === index}
                      onClick={() => selectOption(index)}
                    >
                      <span>{index === 0 ? 'Recommended' : 'Option ' + (index + 1)}</span>
                      <strong>{Math.round(option.comparison!.after * 100)}%</strong>
                    </button>
                  ))}
                </div>
              )}
              {comparison && hasChange && (
                <div className="scoreChange" role="status">
                  <ShieldCheck />
                  <span>
                    {baseline.sections.length > 1
                      ? 'Section ' + (comparison.section + 1) + ' AI score'
                      : 'AI score'}
                  </span>
                  <strong>
                    {Math.round(comparison.before * 100)}% <ArrowRight aria-label="decreases to" />{' '}
                    {Math.round(comparison.after * 100)}%
                  </strong>
                </div>
              )}
              <p role="status">
                {batch?.incomplete && hasChange
                  ? 'Some checks were unavailable. Only verified edits are shown.'
                  : options.length > 1 && choice !== 0
                    ? 'This edit also passed the checks. Compare it with the recommendation.'
                    : tied
                      ? 'The lowest scores tied. This edit keeps more of your original wording.'
                      : options.length > 1
                        ? 'Recommended for the lowest verified score. Review the wording before accepting.'
                        : hasChange && (batch?.checked ?? 0) > 1
                          ? 'Only this edit passed all checks and lowered the score. Review it before accepting.'
                          : proposal.explanation}
              </p>
              {batch?.retry && !hasChange && (
                <button
                  className="link"
                  onClick={() => {
                    force.current = true
                    show(null)
                    retry(attempt + 1)
                  }}
                >
                  Try again
                </button>
              )}
            </>
          ) : (
            <p role="status" className="row">
              <LoaderCircle className="spin" /> Comparing edits for meaning, voice and AI score…
            </p>
          )}
          {passage && (
            <div className="preview">
              <div className="kicker">
                {kept ? (edited ? 'Edited passage' : 'Kept passage') : 'Original'}
              </div>
              <div className="quote">
                {hasChange
                  ? diff.map((part, i) =>
                      part.added ? null : part.removed ? <del key={i}>{part.value}</del> : part.value,
                    )
                  : passage}
              </div>
              {custom != null ? (
                <>
                  <label className="kicker" htmlFor="manual">
                    Your version
                  </label>
                  <textarea
                    id="manual"
                    autoFocus
                    rows={4}
                    value={custom}
                    onChange={(e) => edit(e.target.value)}
                  />
                </>
              ) : (
                !kept &&
                hasChange && (
                  <>
                    <div className="kicker green">
                      {proposal?.source === 'remote' ? 'AI suggestion' : 'Local suggestion'}
                    </div>
                    <div className="quote">
                      {diff.map((part, i) =>
                        part.removed ? null : part.added ? <ins key={i}>{part.value}</ins> : part.value,
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          )}
          {hasChange && text.length - passage.length + (target?.length ?? 0) > 30000 && (
            <p role="alert">Shorten this edit to stay within 30,000 characters.</p>
          )}
          <div className="actions">
            {kept && (
              <button className="outline" onClick={() => step(remaining ? 2 : 0)}>
                {remaining ? 'Continue' : 'Back to summary'}
              </button>
            )}
            {!kept && (custom != null || hasChange) && (
              <button
                className="primary"
                disabled={!hasChange || text.length - passage.length + (target?.length ?? 0) > 30000}
                onClick={() => target != null && change(target)}
              >
                <Check />
                {custom != null ? 'Apply edit' : 'Accept change'}
              </button>
            )}
            {custom == null ? (
              <button className={kept || hasChange ? 'outline' : 'primary'} onClick={keep}>
                {kept ? 'Reopen' : g.unmapped ? 'Mark reviewed' : 'Keep as is'}
              </button>
            ) : (
              <button className="outline" onClick={() => edit(null)}>
                Cancel
              </button>
            )}
            {!kept && custom == null && passage && (
              <button className="plain" onClick={() => edit(target || passage)}>
                <PenLine />
                {target ? 'Refine edit' : 'Edit myself'}
              </button>
            )}
          </div>
          <details>
            <summary>
              Why this highlight? ({g.features.length}) <ChevronDown />
            </summary>
            <p>
              These patterns increased the AI score. Keep as is reviews them together for this passage.
            </p>
            <FeatureList features={g.features} />
          </details>
        </>
      )}
    </section>
  )
}

export function Empty({
  busy,
  empty,
  error,
  delayed,
  useAccount,
  check,
  tryExample,
  cancel,
}: {
  busy: boolean
  empty: boolean
  error: string
  delayed: boolean
  useAccount?: () => void
  check: () => void
  tryExample: () => void
  cancel: () => void
}) {
  return (
    <section className="card blank">
      {busy ? (
        <LoaderCircle className="spin" />
      ) : empty ? (
        <PenLine />
      ) : error ? (
        <ShieldCheck />
      ) : (
        <ScanText />
      )}
      <h2>
        {busy
          ? 'Reviewing your draft'
          : error
            ? delayed
              ? 'Try again in a moment'
              : 'Check your draft'
            : empty
              ? 'Start with your words'
              : 'Ready for review'}
      </h2>
      <p role="status">
        {busy
          ? 'You can keep editing. The first scan can take a little longer while the model starts.'
          : error ||
            (empty
              ? 'Paste a draft or open a text file. You’ll be able to check each highlighted passage here.'
              : 'Check this version to refresh the scores and review the highlighted passages.')}
      </p>
      {useAccount && !busy && error && (
        <button className="primary" onClick={useAccount}>
          Try with my account
        </button>
      )}
      <button className="outline" onClick={busy ? cancel : empty ? tryExample : check}>
        {busy ? 'Cancel check' : empty ? 'Try the example' : error ? 'Retry check' : 'Check draft'}
      </button>
    </section>
  )
}
