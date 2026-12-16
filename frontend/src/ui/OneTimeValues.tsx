import { useEffect, useId, useRef, useState } from 'react'
import { t } from '../strings/en'
import { Button } from './Button'

// One-time values live only in this tree's props/state (D5): no cache, no storage, no logs.
// confirmation and filename adapt the text to values other than recovery codes (such as tokens).
// intro explains what to do with the values; wide puts each value on its own full-width line (long values).
export function OneTimeValues({ title, values, onDone, confirmation = t('oneTime.confirmation'), filename = t('oneTime.filename'), intro, wide = false }:
  { title: string; values: string[]; onDone: () => void; confirmation?: string; filename?: string; intro?: string; wide?: boolean }) {
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const box = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => titleRef.current?.focus(), []) // announce the view change

  // Clear first, then set: that way the screen reader also announces a second copy.
  function report(text: string) {
    setMessage('')
    setTimeout(() => setMessage(text), 50)
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(values.join('\n'))
      report(t('oneTime.copied'))
    } catch {
      report(t('oneTime.copyUnavailable')) // missing API or denied permission
    }
  }

  function save() {
    const url = URL.createObjectURL(new Blob([values.join('\n') + '\n'], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 0) // after the click, otherwise the download can abort
  }

  return (
    <section className="flex flex-col gap-4.5">
      <h2 ref={titleRef} tabIndex={-1} className="text-title font-semibold tracking-tight">{title}</h2>
      {intro && <p className="m-0 text-sm">{intro}</p>}
      <ul className={`code grid grid-cols-1 gap-1.5 rounded-lg bg-bg p-3 ${wide ? 'break-all text-sm' : 'text-lg sm:grid-cols-2'}`}>
        {values.map((w) => <li key={w}>{w}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void copy()}>{t('oneTime.copy')}</Button>
        <Button onClick={save}>{t('oneTime.saveFile')}</Button>
      </div>
      <p role="status" className="min-h-5 text-sm">{message}</p>
      <div className="flex items-center gap-2.5">
        <input id={box} type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="size-5 accent-accent" />
        <label htmlFor={box}>{confirmation}</label>
      </div>
      <Button kind="primary" disabled={!confirmed} onClick={onDone}>{t('oneTime.continue')}</Button>
    </section>
  )
}
