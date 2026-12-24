import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import {
  ArrowDownToLine,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  ClipboardCopy,
  Cloud,
  Download,
  FilePlus2,
  FolderOpen,
  History,
  Laptop,
  LoaderCircle,
  LockKeyhole,
  PenLine,
  Redo2,
  RefreshCw,
  ScanText,
  Square,
  WandSparkles,
  Undo2,
  X,
  ChevronUp,
  ListChecks,
} from 'lucide-react'
import { Editor, type EditorHandle } from './Editor'
import { Modal, Review, Scores, Empty } from './Panels'
import {
  afterEdit,
  groupFeatures,
  isKept,
  queueAfterEdit,
  resumeReview,
  type Draft,
  type Mode,
  type Group,
} from './review'
import { SuggestionCache, CheckUnavailable, request, scan, type Status } from './api'
import { fixAll, type FixProgress } from './fix-all'
import { ComparisonPanel } from './ComparisonPanel'
import WebsiteCheck from './WebsiteCheck'
import {
  ComparisonError,
  createCheck,
  describeEntry,
  disabled,
  names,
  providers,
  type Prompt,
  type Entry,
  type Selection,
} from './comparison'
import example from './example.json'

type Snapshot = { draft: Draft; batch?: boolean }
const sample: Draft = {
  title: 'The last ferry home',
  text: example.text,
  kept: [],
  edits: 0,
  scan: { mode: 'space', revision: 0, sections: example.sections },
}
const blank: Draft = { title: '', text: '', kept: [], edits: 0, scan: null }
const MAX = 30000
type Dialog =
  'external' | 'ai' | 'localCheck' | 'settings' | 'help' | 'export' | 'permission' | 'replace' | null
function download(name: string, data: string) {
  const url = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
export default function App() {
  const [selection, setSelection] = useState<Selection>(disabled)
  const [pendingCheck, setPendingCheck] = useState<Prompt | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const activeProviders = providers.filter((p) => selection[p] !== 'off')
  function resetComparison() {
    setSelection(disabled)
    setEntries([])
  }
  const [draft, setDraft] = useState<Draft>(sample)
  const [version, tick] = useState(0)
  const [status, setStatus] = useState<Status | null>(null)
  const [mode, setMode] = useState<Mode | null>(null)
  const [choice, chooseQuota] = useState(false)
  const [signedIn, setQuota] = useState(false)
  const [consent, allow] = useState(false)
  const [rewriteChoice, setRewriteChoice] = useState<string | null>(null)
  const [editorConsent, allowEditor] = useState('')
  const rewriteOptions = status?.rewriteProviders ?? []
  const selectedEditor =
    rewriteOptions.find((p) => p.id === rewriteChoice) ?? rewriteOptions[0] ?? null
  const activeRewriteHost = selectedEditor?.host ?? status?.rewriteHost ?? null
  const activeRewriteModel = selectedEditor?.model ?? status?.rewriteModel ?? null
  const activeRewriteProvider = rewriteOptions.length > 1 ? selectedEditor?.id ?? null : null
  const editorId = JSON.stringify([activeRewriteHost, activeRewriteModel])
  const [autoChoice, chooseAuto] = useState(true)
  const [cache] = useState(() => new SuggestionCache())
  useEffect(() => () => cache.clear(), [cache])
  const automatic = !!activeRewriteHost && editorConsent === editorId
  const editorName =
    selectedEditor?.label ||
    (activeRewriteHost === 'router.huggingface.co'
      ? 'Hugging Face' + (activeRewriteModel?.endsWith(':deepinfra') ? ' via DeepInfra' : '')
      : activeRewriteHost === 'api.deepseek.com'
        ? 'DeepSeek'
        : activeRewriteHost)
  const editorInfo = (
    <>
      For each selected passage, {editorName} receives the text, up to 240 characters on each side and
      the detector’s observations. Each passage can use two paid editing requests and up to three
      detector checks. Fix all repeats this for each open passage and rechecks each change. Avoid
      confidential text.
    </>
  )
  function setEditing(value: string) {
    if (value !== editorConsent || !value) cache.clear()
    allowEditor(value)
    chooseAuto(value !== 'local')
  }
  const running = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<FixProgress | null>(null)
  const [summary, setSummary] = useState('')
  useEffect(() => () => running.current?.abort(), [])
  const [busy, setBusy] = useState(false)
  const [delayed, setDelayed] = useState(false)
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const [active, pick] = useState<string | null>(null)
  const [section, setSection] = useState(0)
  const [dialog, open] = useState<Dialog>(null)
  const [pending, replace] = useState<Draft>(blank)
  const [expanded, expand] = useState(false)
  const editor = useRef<EditorHandle>(null),
    file = useRef<HTMLInputElement>(null),
    rail = useRef<HTMLDivElement>(null)
  const revision = useRef(0),
    lastInput = useRef(0),
    back = useRef<Snapshot[]>([]),
    forward = useRef<Snapshot[]>([])
  const current = useRef<AbortController | null>(null),
    timer = useRef<number | undefined>(undefined)
  const shouldCheck = useRef(false)
  const engine = mode ?? (status?.ready || status?.publicSpace === false ? 'local' : 'space')
  const { text, scan: result, kept, title } = draft
  const sections = result?.sections ?? []
  const groups = useMemo(() => (result ? groupFeatures(text, result.sections) : []), [result, text])
  const reviewed = useCallback((g: Group) => !!result && isKept(g, kept, result.mode), [kept, result])
  const remaining = groups.filter((g) => !reviewed(g))
  const selected = groups.find((g) => g.id === active) ?? remaining[0] ?? null
  const highlights = useMemo(
    () =>
      groups.flatMap((g) =>
        g.hits.map((h) => ({ start: h.start, end: h.end, id: g.id, reviewed: reviewed(g) })),
      ),
    [groups, reviewed],
  )
  const count = text.trim() ? text.trim().split(/\s+/u).length : 0
  const initial = result === sample.scan
  const dirty = draft !== sample && draft !== blank
  const allowed = engine === 'local' ? !!status?.ready : consent
  useEffect(() => {
    let disposed = false
    const update = () =>
      request<Status>('status', AbortSignal.timeout(5000))
        .then((v) => {
          if (!disposed) setStatus(v)
        })
        .catch(() => {
          if (!disposed) setStatus(null)
        })
    update()
    const id = setInterval(update, 18000)
    return () => {
      disposed = true
      clearInterval(id)
    }
  }, [])
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => notify(''), 3500)
    return () => clearTimeout(id)
  }, [notice])
  useEffect(() => {
    if (selected) {
      setSection(selected.section)
      if (!selected.unmapped && active) editor.current?.reveal(selected.start, selected.end)
    }
  }, [active, selected])
  const stop = useCallback(() => {
    current.current?.abort()
    current.current = null
    window.clearTimeout(timer.current)
    shouldCheck.current = false
    setBusy(false)
  }, [])
  function assign(d: Draft) {
    stop()
    setDelayed(false)
    report('')
    setSummary('')
    notify('')
    setDraft(d)
    tick(++revision.current)
    pick(d.cursor ?? null)
    setSection(0)
  }
  function saveUndo(previous: Draft, batch = false) {
    back.current.push({ draft: previous, batch })
    if (back.current.length > 80) back.current.shift()
    forward.current = []
  }
  function record(d: Draft, typing = false, previous = draft) {
    const now = Date.now()
    if (!typing || now - lastInput.current > 700 || draft.scan) {
      saveUndo(previous)
    }
    lastInput.current = typing ? now : 0
    assign(d)
  }
  function history(redo = false) {
    const dest = redo ? forward : back,
      other = redo ? back : forward
    const snapshot = dest.current.pop()
    if (!snapshot) return
    const { draft: prev, batch } = snapshot
    other.current.push({ draft, batch })
    lastInput.current = 0
    assign(prev)
    notify(
      batch
        ? redo
          ? 'Fix all restored'
          : 'All automatic changes undone'
        : redo
          ? 'Change restored'
          : 'Change undone',
    )
    if (!prev.scan && prev.text.trim() && allowed && (draft.scan || draft.edits))
      shouldCheck.current = true
  }
  function changeText(next: string, typing = true, replacement?: string) {
    if (text === next) return
    const changed = afterEdit(draft, next)
    const auto = !!result || shouldCheck.current || !!current.current || !typing
    if (selected && result && replacement != null) {
      changed.resume = queueAfterEdit(groups, selected, replacement, result.mode)
    }
    record(
      { ...changed, edits: draft.edits + (typing ? 0 : 1) },
      typing,
      changed.resume ? { ...draft, cursor: selected?.id } : draft,
    )
    if (!next.trim()) {
      resetComparison()
      allow(false)
      setQuota(false)
      chooseQuota(false)
      setEditing('')
      return
    }
    if (next.length > MAX) {
      report(
        'This editor checks up to 30,000 characters per draft. Your text is still available to copy or export.',
      )
      return
    }
    if (!typing) {
      notify('Edit applied. You can undo at any time.')
      expand(true)
    }
    if (auto && allowed) {
      shouldCheck.current = true
      setMode(engine)
    } else if (!typing) open(engine === 'space' ? 'permission' : 'settings')
  }
  function check(permitted = consent, using = engine, account = signedIn, confirmed = false) {
    if (!text.trim() || busy || running.current) return
    setSummary('')
    if (!status) {
      setDraft((d) => ({ ...d, scan: null }))
      report('Review server unavailable. Start Folio and retry.')
      return
    }
    if (text.length > MAX) {
      report('Check up to 30,000 characters at a time.')
      return
    }
    if (using === 'space' && !permitted) {
      open('permission')
      return
    }
    if (using === 'local' && status && !status.ready) {
      open('settings')
      return
    }
    if (using === 'local' && !confirmed && activeRewriteHost && !editorConsent) {
      open('localCheck')
      return
    }
    stop()
    const rev = revision.current,
      control = new AbortController()
    current.current = control
    setBusy(true)
    setMode(using)
    setDelayed(false)
    report('')
    const timeout = window.setTimeout(
      () => control.abort('timeout'),
      using === 'space' ? 195000 : 300000,
    )
    scan(text, rev, using, permitted, control.signal, using === 'space' && account)
      .then((data) => {
        if (current.current !== control || rev !== revision.current) return
        if (data.revision !== rev || data.mode !== using)
          throw Error('Your draft changed. Check it again.')
        const nextGroups = groupFeatures(text, data.sections)
        const { kept: decisions, next } = resumeReview(draft, nextGroups, using)
        setDraft((d) => ({
          ...d,
          scan: data,
          kept: decisions,
          resume: undefined,
          cursor: next?.id,
        }))
        lastInput.current = 0
        if (draft.resume) choose(next)
        else pick(null)
        setSection(next?.section ?? 0)
        notify(next ? 'Rechecked · Next passage selected' : 'Review updated')
      })
      .catch((e) => {
        if (current.current !== control) return
        setDraft((d) => ({ ...d, scan: null }))
        if (
          control.signal.aborted ||
          e instanceof TypeError ||
          (using === 'space' && e instanceof CheckUnavailable)
        ) {
          setDelayed(true)
          report(
            draft.edits
              ? 'Your edit is still in this tab. We couldn’t refresh the scores yet.'
              : 'Your draft is still here. We couldn’t refresh the scores yet.',
          )
        } else report(e.message || 'Please retry your check in a moment.')
      })
      .finally(() => {
        window.clearTimeout(timeout)
        if (current.current === control) {
          setBusy(false)
          current.current = null
        }
      })
  }
  useEffect(() => {
    if (!shouldCheck.current) return
    timer.current = window.setTimeout(() => check(), lastInput.current ? 1400 : 250)
    return () => window.clearTimeout(timer.current)
  }, [version])
  function swap(d: Draft) {
    resetComparison()
    assign(d)
    allow(false)
    setQuota(false)
    chooseQuota(false)
    setEditing('')
    back.current = []
    forward.current = []
    lastInput.current = 0
    expand(false)
    open(null)
    if (d !== sample) requestAnimationFrame(() => editor.current?.focus())
  }
  function start(d: Draft) {
    if (running.current) return
    if (dirty && (text || title)) {
      replace(d)
      open('replace')
    } else swap(d)
  }
  function choose(g: Group | null) {
    pick(g?.id ?? null)
    expand(true)
    if (rail.current) rail.current.scrollTop = 0
  }
  function keep() {
    if (!selected || !result) return
    const { start, end, signature } = selected,
      was = reviewed(selected)
    const next = was
      ? kept.filter((k) => !isKept(selected, [k], result.mode))
      : [...kept, { start, end, signature, scope: result.mode }]
    record({ ...draft, kept: next, cursor: undefined })
    const ordered = [
      ...groups.slice(groups.indexOf(selected) + 1),
      ...groups.slice(0, groups.indexOf(selected)),
    ]
    choose(was ? selected : (ordered.find((g) => !reviewed(g)) ?? null))
    notify(was ? 'Passage reopened' : 'Kept as written')
  }
  function step(dir: number) {
    setSummary('')
    if (dir === 2) {
      choose(remaining[0] ?? null)
      return
    }
    if (dir === 0 || (groups.length === 1 && reviewed(groups[0]) && selected)) {
      choose(null)
      return
    }
    const i = selected ? groups.indexOf(selected) : dir > 0 ? -1 : 0
    choose(groups[(i + dir + groups.length) % groups.length] ?? null)
  }
  function changeEngine(m: Mode) {
    stop()
    if (m !== engine || (result && result.mode !== m)) {
      assign({ ...draft, scan: null, kept: [], resume: undefined, cursor: undefined })
      setEditing('')
      back.current = []
      forward.current = []
    }
    cache.clear()
    setSummary('')
    setMode(m)
    allow(false)
    setQuota(false)
    chooseQuota(false)
    open(null)
  }
  const canFix =
    result?.receipt &&
    allowed &&
    result.mode === engine &&
    status &&
    remaining.some(
      (g) =>
        !g.unmapped && (activeProviders.length > 0 || Math.round(sections[g.section].score * 100) > 0),
    )
  const undoBatch = back.current.at(-1)?.batch
  function cancelFix(undo = false) {
    if (!running.current) return
    running.current.abort()
    running.current = null
    cache.cancelPending()
    setProgress(null)
    if (undo) history()
    else setSummary('Fix all stopped. Only rechecked changes were kept.')
  }
  function startFix() {
    if (activeProviders.some((p) => selection[p] === 'api')) open('external')
    else void beginFix()
  }
  async function beginFix() {
    if (!canFix || busy || running.current) return
    stop()
    const controller = new AbortController()
    running.current = controller
    if (summary) cache.clear()
    const original = { ...draft, cursor: selected?.id }
    let count = 0
    let compared = 0
    lastInput.current = 0
    setSummary('')
    notify('')
    expand(true)
    if (rail.current) rail.current.scrollTop = 0
    try {
      const outcome = await fixAll({
        initial: original,
        checkExternal: activeProviders.length ? createCheck(selection, setPendingCheck) : undefined,
        record: (entry) => {
          if (entry.readings.length) compared++
          setEntries((prev) => [...prev, entry])
        },
        revision: revision.current,
        cache,
        remote: automatic,
        signedIn,
        rewriteProvider: activeRewriteProvider,
        signal: controller.signal,
        progress: (state) => {
          setProgress(state)
          pick(state.group)
        },
        commit: (updated, rev) => {
          if (count === 0) saveUndo(original, true)
          count++
          revision.current = rev
          tick(rev)
          setDraft(updated)
          pick(updated.cursor ?? null)
        },
      })
      if (controller.signal.aborted) return
      pick(outcome.next ?? null)
      let applied = count === 1 ? '1 change applied.' : count + ' changes applied.'
      if (activeProviders.length)
        applied += compared
          ? ' Compared ' + compared + ' candidate' + (compared === 1 ? '' : 's') + ' externally.'
          : ' No candidate qualified for an external check.'
      setSummary(
        outcome.remaining ? applied + ' Review the remaining highlights or try Fix all again.' : applied,
      )
    } catch (e) {
      if (controller.signal.aborted) return
      cache.cancelPending()
      setSummary(
        e instanceof ComparisonError
          ? e.message + ' Fix all stopped. Only completed edits were kept.'
          : 'Fix all stopped because a check failed. Only rechecked changes were kept. Try again in a moment.',
      )
    } finally {
      if (running.current === controller) {
        running.current = null
        setProgress(null)
      }
    }
  }
  const filename = (title.trim() || 'Folio draft').replace(/[\\/:*?"<>|]/g, '-')
  const exportText = (title.trim() ? title.trim() + '\n\n' : '') + text
  const reviewBody = (
    <div className="reviewBody" ref={rail}>
      <Scores
        sections={busy ? [] : sections}
        index={Math.min(section, Math.max(sections.length - 1, 0))}
        setIndex={(i) => {
          if (progress) return
          setSummary('')
          choose(groups.find((g) => g.section === i) ?? null)
          setSection(i)
        }}
        sample={initial && !busy}
        busy={busy}
      />
      {result && !busy && (
        <ComparisonPanel
          selection={selection}
          change={setSelection}
          available={status?.providers ?? []}
          history={entries}
          words={count}
          locked={!!progress}
        />
      )}
      {!progress && (summary || undoBatch) && (
        <div className="fixSummary" role="status">
          <span>{summary || 'Fix all applied.'}</span>
          {undoBatch && (
            <button className="link" onClick={() => history()}>
              <Undo2 /> Undo all
            </button>
          )}
        </div>
      )}
      {progress ? (
        <section className="card review fixing">
          <div className="row">
            <h2>Fixing passages</h2>
            <span className="grow" />
            <button className="outline" onClick={() => cancelFix()}>
              <Square /> Stop
            </button>
          </div>
          <div role="status">
            <p className="row">
              <LoaderCircle className="spin" />
              {progress.stage === 'external'
                ? 'Checking the full draft with selected detectors…'
                : progress.stage === 'comparing'
                  ? 'Comparing verified edits…'
                  : 'Rechecking the revised draft…'}
            </p>
            <div className="caption">
              Passage {progress.attempted} · {progress.applied} applied · {remaining.length} open
            </div>
          </div>
          <div className="preview">
            <div className="quote">{progress.passage}</div>
          </div>
          {progress.applied > 0 && (
            <button className="link" onClick={() => cancelFix(true)}>
              <Undo2 /> Undo all
            </button>
          )}
        </section>
      ) : result && !busy ? (
        <Review
          key={version + '-' + selected?.id + '-' + result.revision}
          group={selected}
          position={selected ? groups.indexOf(selected) : -1}
          total={groups.length}
          remaining={remaining.length}
          kept={!!selected && reviewed(selected)}
          edited={!!selected && kept.some((k) => k.edited && isKept(selected, [k], result.mode))}
          revision={version}
          text={text}
          fixAll={canFix ? startFix : undefined}
          paused={!!summary}
          step={step}
          keep={keep}
          change={(v) => {
            if (selected)
              changeText(text.slice(0, selected.start) + v + text.slice(selected.end), false, v)
          }}
          available={!!activeRewriteHost}
          automatic={automatic}
          rewriteProvider={activeRewriteProvider}
          baseline={result}
          permitted={allowed && result.mode === engine}
          signedIn={signedIn}
          recheck={() => check()}
          cache={cache}
          enable={() => open('ai')}
          onExport={() => open('export')}
          edits={draft.edits}
        />
      ) : (
        <Empty
          busy={busy}
          empty={!text.trim()}
          error={error}
          check={() => check()}
          delayed={delayed}
          useAccount={
            delayed && engine === 'space' && !signedIn && status?.spaceAccount
              ? () => {
                  chooseQuota(true)
                  open('permission')
                }
              : undefined
          }
          tryExample={() => start(sample)}
          cancel={() => {
            stop()
            notify('Check cancelled')
          }}
        />
      )}
      <div className="modelnote">
        <LockKeyhole />
        {initial
          ? 'Saved example · Check to refresh scores'
          : engine === 'space'
            ? consent
              ? signedIn
                ? 'Hugging Face · Auto-recheck on'
                : 'Public Space · Auto-recheck on'
              : 'Public Space · Permission before sending'
            : 'Local DetectorScope analysis'}
      </div>
    </div>
  )
  return (
    <>
      <header>
        <div className="wrap">
          <div className="brand">
            <img src="/folio.svg" alt="" />
            Folio
          </div>
          <span className="divider" />
          <span className="studio">Writing studio</span>
          <span className="grow" />
          <button disabled={!!progress} className="engine" onClick={() => open('settings')}>
            {engine === 'space' ? <Cloud /> : <Laptop />}
            <span>{engine === 'local' ? 'Local model' : 'Hugging Face'}</span>
            <ChevronDown />
          </button>
          <button className="icon" aria-label="Help and shortcuts" onClick={() => open('help')}>
            <CircleHelp />
          </button>
          <button className="primary" disabled={!text.trim()} onClick={() => open('export')}>
            <Download /> Export
          </button>
        </div>
      </header>
      <main className="wrap">
        <nav inert={!!progress}>
          <button onClick={() => start(blank)}>
            <FilePlus2 />
            New draft
          </button>
          <button onClick={() => file.current?.click()}>
            <FolderOpen />
            Open .txt
          </button>
          <input
            hidden
            ref={file}
            type="file"
            accept=".txt,text/plain"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              if (!/\.txt$/i.test(f.name) || f.size > 120000) {
                notify('Choose a plain .txt file up to 120 KB.')
                return
              }
              try {
                const val = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
                if (val.includes('\0')) throw Error()
                start({
                  ...blank,
                  text: val.replace(/\r\n?/g, '\n'),
                  title: f.name.replace(/\.txt$/i, ''),
                })
              } catch {
                notify('Unable to load this file. Choose a UTF-8 text file.')
              }
            }}
          />
          <span className="grow" />
          <button
            className="icon"
            aria-label="Undo"
            title="Undo"
            onClick={() => history()}
            disabled={!back.current.length}
          >
            <Undo2 />
          </button>
          <button
            className="icon"
            aria-label="Redo"
            title="Redo"
            onClick={() => history(true)}
            disabled={!forward.current.length}
          >
            <Redo2 />
          </button>
          <span className="divider" />
          <button
            className="run"
            disabled={!text.trim() || busy}
            onClick={() => {
              expand(true)
              check()
            }}
          >
            {busy ? <LoaderCircle className="spin" /> : result ? <RefreshCw /> : <ScanText />}
            {busy ? 'Checking…' : result ? 'Recheck' : 'Check draft'}
          </button>
        </nav>
        <div className="workspace">
          <article>
            <div
              inert={!!progress}
              className="paper"
              onClick={(event) => {
                if (event.target === event.currentTarget) editor.current?.focus()
              }}
            >
              <div className="row meta">
                <span className="kicker">{initial ? 'Example draft' : 'My draft'}</span>
                <span className="dot" />
                {count} {count === 1 ? 'word' : 'words'}
                <span className="grow" />
                {initial && (
                  <button className="link" onClick={() => start(blank)}>
                    <PenLine />
                    Use my text
                  </button>
                )}
              </div>
              <input
                className="title"
                value={title}
                placeholder="Untitled draft"
                maxLength={150}
                aria-label="Draft title (excluded from analysis)"
                onChange={(e) => {
                  const name = e.target.value
                  setDraft((d) => ({ ...d, title: name }))
                  for (const snap of [back, forward])
                    snap.current = snap.current.map((item) => ({
                      ...item,
                      draft: { ...item.draft, title: name },
                    }))
                }}
              />
              <Editor
                ref={editor}
                text={text}
                onChange={changeText}
                highlights={highlights}
                active={selected?.id ?? null}
                onSelect={(id) => {
                  setSummary('')
                  choose(groups.find((g) => g.id === id) ?? null)
                }}
                onRedo={() => history(true)}
                onUndo={() => history()}
                placeholder="Paste your text here, or start writing…"
              />
              {!text && (
                <div className="startActions">
                  <button
                    className="outline"
                    onClick={async () => {
                      try {
                        const v = await navigator.clipboard.readText()
                        if (!v) throw Error()
                        changeText(v.replace(/\r\n?/g, '\n'))
                        editor.current?.focus()
                      } catch {
                        notify('Paste directly into the editor with ⌘V or Ctrl+V.')
                        editor.current?.focus()
                      }
                    }}
                  >
                    <ClipboardCopy />
                    Paste text
                  </button>
                  <button onClick={() => start(sample)}>
                    <BookOpen />
                    Try example
                  </button>
                </div>
              )}
            </div>
            <div className="paperbottom">
              <span>
                <i className="keyOpen" />
                To review
              </span>
              <span>
                <i className="keyDone" />
                Reviewed
              </span>
              <span className="grow" />
              <span>{text.length.toLocaleString()} characters</span>
            </div>
          </article>
          <aside className={expanded ? 'open' : ''}>
            <button aria-expanded={expanded} className="mobileToggle" onClick={() => expand(!expanded)}>
              <ListChecks />
              {progress
                ? 'Fixing · ' + progress.applied + ' applied'
                : busy
                  ? 'Checking…'
                  : result
                    ? remaining.length
                      ? remaining.length + ' left to review'
                      : 'Review complete'
                    : error
                      ? 'Retry review'
                      : 'Review draft'}
              <span className="grow" />
              {result && !busy && sections[section] && (
                <span>
                  {100 - Math.round(sections[section].score * 100)}% human ·{' '}
                  {Math.round(sections[section].score * 100)}% AI
                </span>
              )}
              {expanded ? <ChevronDown /> : <ChevronUp />}
            </button>
            {reviewBody}
          </aside>
        </div>
      </main>
      <footer className="wrap">
        <span>Drafts stay in this tab. Export before closing.</span>
        <button onClick={() => open('help')}>
          About DetectorScope <CircleHelp />
        </button>
      </footer>
      {notice && (
        <div className="toast" role="status">
          {notice}
          <button className="icon" onClick={() => notify('')} aria-label="Dismiss">
            <X />
          </button>
        </div>
      )}
      {dialog === 'settings' && (
        <Modal title="Analysis mode" close={() => open(null)}>
          <p>
            Folio checks the body of your draft with DetectorScope FT-SAE. Changing the model resets
            review decisions and history.
          </p>
          <button className="option" onClick={() => changeEngine('local')}>
            <Laptop />
            <span>
              Local model
              <small>
                {status?.ready
                  ? 'Available on this machine · ' + status.device
                  : 'Weights unavailable. Run the model installer to use local analysis.'}
              </small>
            </span>
            {engine === 'local' && <Check />}
          </button>
          {status?.publicSpace !== false && (
            <button className="option" onClick={() => changeEngine('space')}>
              <Cloud />
              <span>
                Hugging Face
                <small>
                  Authors’ public demo on shared GPU capacity. Your text may be cached. Avoid sensitive
                  material.
                </small>
              </span>
              {engine === 'space' && <Check />}
            </button>
          )}
          {!status && <p>The local API is unavailable. Start Folio to run new scans.</p>}
          {consent && (
            <button
              className="outline"
              onClick={() => {
                stop()
                cache.clear()
                allow(false)
                setQuota(false)
                chooseQuota(false)
                open(null)
              }}
            >
              Stop sending automatic checks
            </button>
          )}
          <h3>AI suggestions</h3>
          <p>
            {activeRewriteHost
              ? automatic
                ? 'Folio compares up to three edits and recommends the lowest verified AI score.'
                : 'Local suggestions are active until you enable AI for this draft.'
              : 'Configure DEEPSEEK_API_KEY, QWEN_API_KEY / DASHSCOPE_API_KEY, or HF_TOKEN on the server. Local suggestions still work.'}
          </p>
          {rewriteOptions.length > 1 && (
            <label className="quotaOption">
              <span>
                AI editing model
                <small>{activeRewriteModel}</small>
              </span>
              <select
                aria-label="AI editing model"
                value={selectedEditor?.id ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value
                  const next = rewriteOptions.find((p) => p.id === nextId)
                  setRewriteChoice(nextId)
                  cache.clear()
                  if (automatic && next) {
                    allowEditor(JSON.stringify([next.host, next.model]))
                  }
                }}
              >
                {rewriteOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label} · {option.model}
                  </option>
                ))}
              </select>
            </label>
          )}
          {activeRewriteHost && (
            <button
              className="outline"
              onClick={() => {
                if (automatic) {
                  setEditing('local')
                  open(null)
                } else open('ai')
              }}
            >
              {automatic ? 'Use local suggestions only' : 'Enable AI suggestions'}
            </button>
          )}
          <p className="caption">Local setup command</p>
          <code>.venv/bin/python -m scripts.download</code>
        </Modal>
      )}
      {(dialog === 'ai' || dialog === 'localCheck') && (
        <Modal title="Use automatic AI suggestions?" close={() => open(null)}>
          <p>
            Folio compares up to three edits and recommends the one with the lowest verified AI score.
            You’ll see it only if the wording checks pass and DetectorScope gives it a lower AI score.
          </p>
          <p>{editorInfo}</p>
          <div className="actions">
            {[true, false].map((enabled) => (
              <button
                key={String(enabled)}
                className={enabled ? 'primary' : 'outline'}
                onClick={() => {
                  setEditing(enabled ? editorId : 'local')
                  open(null)
                  if (dialog === 'localCheck') check(false, 'local', false, true)
                }}
              >
                {enabled ? 'Enable AI suggestions' : 'Use local suggestions'}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog === 'permission' && (
        <Modal
          title="Check on Hugging Face?"
          close={() => {
            chooseQuota(signedIn)
            chooseAuto(editorConsent !== 'local')
            open(null)
          }}
        >
          <p>
            The{' '}
            <a
              href="https://huggingface.co/spaces/liamdugan/detector-scope-demo"
              target="_blank"
              rel="noreferrer"
            >
              public DetectorScope demo
            </a>{' '}
            receives this draft, proposed edits in context before you see them, and revised drafts after
            you accept or pause typing. Folio tests up to three versions per selected passage. The
            service may cache submissions. Avoid confidential material.
          </p>
          <p>
            Permission lasts for this draft in this tab. You can stop automatic checks in Analysis mode.
          </p>
          {activeRewriteHost && (
            <label className="quotaOption">
              <input
                type="checkbox"
                checked={autoChoice}
                onChange={(e) => chooseAuto(e.target.checked)}
              />
              <span>
                Suggest AI edits automatically
                <small>{editorInfo}</small>
              </span>
            </label>
          )}
          {status?.spaceAccount && (
            <label className="quotaOption">
              <input type="checkbox" checked={choice} onChange={(e) => chooseQuota(e.target.checked)} />
              <span>
                Check with my Hugging Face account
                <small>
                  Use this for the draft and its rechecks. On paid plans, checks beyond the daily
                  allowance may use credits.
                </small>
              </span>
            </label>
          )}
          <div className="actions">
            <button
              className="primary"
              onClick={() => {
                if (activeRewriteHost) setEditing(autoChoice ? editorId : 'local')
                allow(true)
                open(null)
                setQuota(!!status?.spaceAccount && choice)
                check(true, 'space', !!status?.spaceAccount && choice)
              }}
            >
              Allow and check
            </button>
            <button
              className="outline"
              onClick={() => {
                chooseQuota(signedIn)
                chooseAuto(editorConsent !== 'local')
                open(null)
              }}
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {pendingCheck && (
        <WebsiteCheck
          key={pendingCheck.provider + pendingCheck.phase + pendingCheck.text}
          item={pendingCheck}
          cancel={() => cancelFix()}
        />
      )}
      {dialog === 'external' && (
        <Modal title="Confirm external checks" close={() => open(null)}>
          <p>
            {activeProviders
              .filter((p) => selection[p] === 'api')
              .map((p) => names[p])
              .join(' and ')}{' '}
            will receive the full draft and up to three candidate drafts per passage. Each scan may cost
            credits. Avoid private writing.
          </p>
          <p>
            At least one external detector must improve. Any worse result blocks the edit. A missing
            check stops the run.
          </p>
          <div className="actions">
            <button onClick={() => open(null)}>Cancel</button>
            <button
              className="primary"
              onClick={() => {
                open(null)
                void beginFix()
              }}
            >
              Allow and run
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'help' && (
        <Modal title="Using Folio" close={() => open(null)}>
          <p>
            Open a plain text file or paste your own writing. Give it a title for export. Only the body
            is analyzed. Use Check draft, then select any amber marking to see its evidence and possible
            edits.
          </p>
          <p>
            Folio tests up to three changes separately on copies of your draft. The lowest verified score
            is recommended. Select an alternative to compare wording. Only edits with a lower displayed
            AI score appear. For long drafts, the edited section must improve without raising another
            section’s score. Review the wording yourself because the model can miss subtle changes.
            Accept change applies the preview and automatically rechecks your draft with DetectorScope,
            then selects the next open passage.
          </p>
          <p>
            <WandSparkles size={15} /> Fix all compares eligible edits for each open highlight and
            rechecks the draft after each change. It uses your current suggestion settings and may use
            credits for each passage. Stop keeps completed changes. Undo all restores the draft and
            review decisions from before the run. Review anything left open and check the final wording.
          </p>
          <p>
            Choose Fix all detectors to add GPTZero or Pangram. Folio compares whole percentages
            separately. AI must not rise and Human must not fall for either provider. At least one must
            improve. DetectorScope may tie in this mode. Missing or changed model versions stop the run.
          </p>
          <p>
            Keep as is reviews all signals for the selected passage. Accepted changes recheck the draft.
            New signals need fresh review. Signals already addressed by an accepted edit count as
            reviewed. Undo restores the previous draft and decisions.
          </p>
          <p>
            Use F8 and Shift+F8 in the editor to move between highlights. Use ⌘/Ctrl+Z to undo. The first
            local scan may take longer while the model loads.
          </p>
          <p>
            Long drafts may be scanned in sections. Scores apply only to the selected section. Review
            completion records your decisions. Detector errors are possible, especially with short or
            mixed-language drafts. Never use scores to judge a person.
          </p>
          <p>
            <a target="_blank" rel="noreferrer" href="https://github.com/google-deepmind/detectorscope">
              DetectorScope
            </a>{' '}
            by Dugan et al. · Apache 2.0 code ·{' '}
            <a target="_blank" rel="noreferrer" href="https://huggingface.co/liamdugan/detector-scope">
              CC BY 4.0 features and heads
            </a>{' '}
            ·{' '}
            <a target="_blank" rel="noreferrer" href="https://gemma.ai/resources/terms/">
              Gemma terms
            </a>
          </p>
        </Modal>
      )}
      {dialog === 'replace' && (
        <Modal title="Replace this draft?" close={() => open(null)}>
          <p>
            Export any changes you want to keep. Replacing the draft clears its history and review
            decisions.
          </p>
          <div className="actions">
            <button className="primary" onClick={() => swap(pending)}>
              Replace draft
            </button>
            <button className="outline" onClick={() => open('export')}>
              Export first
            </button>
            <button onClick={() => open(null)}>Cancel</button>
          </div>
        </Modal>
      )}
      {dialog === 'export' && (
        <Modal title="Export draft" close={() => open(null)}>
          <p>
            {title || 'Untitled draft'} · {count} words. Exported text includes the title and body
            without any highlights.
          </p>
          <button
            className="option"
            onClick={() => {
              download(filename + '.txt', exportText)
              open(null)
            }}
          >
            <ArrowDownToLine />
            Download .txt
          </button>
          <button
            className="option"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(exportText)
                notify('Copied to clipboard')
              } catch {
                notify('Clipboard unavailable. Download a text file instead.')
              }
              open(null)
            }}
          >
            <ClipboardCopy />
            Copy draft
          </button>
          {result && !busy && (
            <button
              className="option"
              onClick={() => {
                download(
                  filename + ' - review.txt',
                  [
                    title || 'Untitled draft',
                    'DetectorScope · ' + (initial ? 'Saved example' : result.mode),
                    remaining.length ? 'Review in progress' : 'Review complete',
                    remaining.length +
                      ' open, ' +
                      (groups.length - remaining.length) +
                      ' reviewed, ' +
                      draft.edits +
                      ' edits applied',
                    'Scores reflect the model, not authorship or the share of generated words.',
                    ...sections.map(
                      (s, i) =>
                        'Section ' +
                        (i + 1) +
                        ' · Human ' +
                        (100 - Math.round(s.score * 100)) +
                        '% · AI ' +
                        Math.round(s.score * 100) +
                        '%',
                    ),
                    ...(entries.length
                      ? [
                          'Fix all history · includes past and undone decisions',
                          ...entries.map(describeEntry),
                        ]
                      : []),
                    ...groups.map(
                      (g) =>
                        (reviewed(g)
                          ? kept.some((k) => k.edited && isKept(g, [k], result.mode))
                            ? 'Edited'
                            : 'Kept'
                          : 'Open') +
                        ' · section ' +
                        (g.section + 1) +
                        ' · ' +
                        (g.unmapped ? 'Document context' : text.slice(g.start, g.end)) +
                        '\n' +
                        g.features.map((f) => f.id + ' ' + f.description).join('\n'),
                    ),
                  ].join('\n\n'),
                )
                open(null)
              }}
            >
              <History />
              Download review summary
            </button>
          )}
        </Modal>
      )}
    </>
  )
}
