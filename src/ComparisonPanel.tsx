import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import {
  describeEntry,
  names,
  percent,
  providers,
  type Entry,
  type Provider,
  type Selection,
} from './comparison'

export function ComparisonPanel({
  selection,
  change,
  available,
  history,
  words,
  locked,
}: {
  selection: Selection
  change: (v: Selection) => void
  available: Provider[]
  history: Entry[]
  words: number
  locked: boolean
}) {
  const [open, setOpen] = useState(false)
  const latest = history.findLast((e) => e.readings.length > 0)
  const active = providers.filter((p) => selection[p] !== 'off')
  return (
    <section className="card comparisons">
      <button
        className="detectorToggle"
        disabled={locked}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal /> Fix all detectors <span className="grow" />
        <span>{active.length + 1} selected</span>
      </button>
      {words > 0 && words < 100 && (
        <p className="caption shortDraft">Short draft · Results may be less reliable under 100 words.</p>
      )}
      {(open || active.length > 0) && (
        <div className="caption detectorList">DetectorScope{active.map((p) => ' + ' + names[p])}</div>
      )}
      {open && (
        <fieldset disabled={locked}>
          <legend>Additional full-draft checks</legend>
          {providers.map((p) => (
            <label key={p}>
              {names[p]}
              <select
                aria-label={names[p] + ' checks'}
                value={selection[p]}
                onChange={(e) => change({ ...selection, [p]: e.target.value })}
              >
                <option value="off">Off</option>
                <option value="website">Enter website scores</option>
                <option value="api" disabled={!available.includes(p)}>
                  {available.includes(p) ? 'Use API' : 'API key required'}
                </option>
              </select>
            </label>
          ))}
          <p>
            With extra checks, at least one external result must improve and none may worsen.
            DetectorScope can stay level. Single previews still use DetectorScope alone.
          </p>
          <p>
            Website entry lets you copy the text and enter each result. API mode sends the full body and
            qualifying alternatives when you confirm a run. Charges may apply.
          </p>
        </fieldset>
      )}
      {latest && (
        <div className="comparisonTable">
          <table>
            <caption>Last comparison · {latest.reason}</caption>
            <thead>
              <tr>
                <th>AI measure</th>
                <th>Before</th>
                <th>Candidate</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>DetectorScope · §{latest.section + 1}</th>
                <td>{percent(latest.before)}%</td>
                <td>{latest.after == null ? '—' : percent(latest.after) + '%'}</td>
              </tr>
              {latest.prior.map((r) => {
                const current = latest.readings.find((v) => v.provider === r.provider)
                return (
                  <tr key={r.provider}>
                    <th>
                      {names[r.provider]}
                      <small>{r.provider === 'pangram' ? 'Coverage' : 'Class probability'}</small>
                    </th>
                    <td>{percent(r.ai)}%</td>
                    <td>{current ? percent(current.ai) + '%' : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p>See history for mixed, assisted and human scores.</p>
        </div>
      )}
      {history.length > 0 && (
        <details>
          <summary>Fix all history · {history.length}</summary>
          <p className="caption">
            Past decisions for this draft, including undone changes. Export the review to keep them.
          </p>
          <div className="entryList">
            {[...history].reverse().map((e, i) => (
              <div className="decision" key={i}>
                {describeEntry(e)}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
