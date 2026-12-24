import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Modal } from './Panels'
import { names, type Prompt } from './comparison'

export default function WebsiteCheck({ item, cancel }: { item: Prompt; cancel: () => void }) {
  const { provider, phase, text, submit } = item
  const [copied, setCopied] = useState('')
  const [version, setVersion] = useState('')
  const [confidence, setConfidence] = useState('')
  const [label, setLabel] = useState('')
  const [values, setValues] = useState(['', '', ''])
  const [ai, middle, human] = values.map(Number)
  const valid =
    version.trim() &&
    label.trim() &&
    values.every((v) => v.trim() && Number(v) >= 0 && Number(v) <= 100) &&
    Math.abs(ai + middle + human - 100) <= 1
  const pangram = provider === 'pangram'
  return (
    <Modal title={names[provider] + ' · ' + phase} close={cancel}>
      <p>
        Scan this exact body without its title. Enter the model version and displayed results. Stop if
        the site cannot scan it.
      </p>
      <textarea
        className="checkBody"
        aria-label="Text to scan"
        readOnly
        value={text}
        onFocus={(e) => e.target.select()}
      />
      <div className="row siteActions">
        <button
          className="outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text)
              setCopied('Copied')
            } catch {
              setCopied('Select and copy above')
            }
          }}
        >
          {copied || 'Copy body'}
        </button>
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={pangram ? 'https://www.pangram.com/dashboard' : 'https://app.gptzero.me/'}
        >
          Open {names[provider]} <ExternalLink size={13} />
        </a>
      </div>
      <div className="checkFields">
        <label>
          Model version
          <input value={version} maxLength={100} onChange={(e) => setVersion(e.target.value)} />
        </label>
        <label>
          Verdict
          <input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </label>
      </div>
      <label className="siteConfidence">
        {pangram ? 'Segment confidence' : 'Confidence'}
        <select value={confidence} onChange={(e) => setConfidence(e.target.value)}>
          <option value="">Unknown or varies</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
      </label>
      <p>{pangram ? 'Text coverage' : 'Class probabilities'} · Enter percentages totaling 100.</p>
      <div className="checkFields">
        {['AI', pangram ? 'AI-assisted' : 'Mixed', 'Human'].map((name, i) => (
          <label key={name}>
            {name} %
            <input
              type="number"
              min={0}
              max={100}
              step="any"
              value={values[i]}
              onChange={(e) => setValues(values.map((v, j) => (i === j ? e.target.value : v)))}
            />
          </label>
        ))}
      </div>
      <div className="actions">
        <button onClick={cancel}>Stop</button>
        <button
          className="primary"
          disabled={!valid}
          onClick={() =>
            submit({
              provider,
              version: version.trim(),
              label: label.trim(),
              confidence: confidence || null,
              ai: ai / 100,
              middle: middle / 100,
              human: human / 100,
            })
          }
        >
          Use result
        </button>
      </div>
    </Modal>
  )
}
