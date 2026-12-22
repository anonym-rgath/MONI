import { useEffect, useId, useRef, useState } from 'react'
import { t } from '../strings/en'
import { Button } from './Button'
import { Icon } from './Icon'

export interface Action { text: string; onClick: () => void; disabled?: boolean; danger?: boolean }

const WIDTH = 208 // panel width in px (w-52)

// Actions of one list entry (CONTRIBUTING, "Page layout"): the most used one stays visible, all others are behind "…".
// name: the entry, for screen readers. Falsy entries in more are skipped, so callers can write conditions inline.
export function RowActions({ name, main, more }: { name: string; main: Action; more: (Action | false)[] }) {
  // fixed, because the scrolling table region would cut the panel off
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useId()
  const actions = more.filter((a) => a !== false)
  const open = place !== null
  const who = <>{' '}<span className="sr-only">{name}</span></> // the space outside, or the accessible name lacks it

  useEffect(() => {
    if (!open) return
    const close = () => setPlace(null)
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); button.current?.focus() } }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', close, true) // the panel does not move with its button
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function toggle() {
    const r = button.current?.getBoundingClientRect()
    if (open || !r) return setPlace(null)
    const left = Math.max(8, r.right - WIDTH)
    const height = actions.length * 44 + 16 // upper bound: rows are 44 px on phones
    setPlace(r.bottom + height + 8 > window.innerHeight && r.top > height ? { left, bottom: window.innerHeight - r.top + 6 } : { left, top: r.bottom + 6 })
  }

  return (
    <div ref={box} className="flex w-max gap-2" onBlur={(e) => { if (e.relatedTarget && !box.current?.contains(e.relatedTarget)) setPlace(null) }}>
      <Button disabled={main.disabled} onClick={main.onClick}>{main.text}{who}</Button>
      {actions.length > 0 && (
        <button ref={button} type="button" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={toggle}
          className="feedback inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-xl border border-control bg-surface hover:bg-track md:min-h-10 md:min-w-10">
          <Icon name="dots" /><span className="sr-only">{t('rowActions.more', { name })}</span>
        </button>
      )}
      {open && (
        <ul id={panel} style={place} className="pop fixed z-20 m-0 w-52 list-none rounded-2xl bg-surface p-2">
          {actions.map((a) => (
            <li key={a.text}>
              <button type="button" disabled={a.disabled}
                // focus first: a dialog opened by the action returns the focus to the element that had it
                onClick={() => { button.current?.focus(); setPlace(null); a.onClick() }}
                className={`feedback min-h-11 w-full cursor-pointer rounded-lg px-3 text-left font-medium hover:bg-track disabled:cursor-not-allowed disabled:opacity-50 md:min-h-9 ${a.danger ? 'text-crit-text' : ''}`}>
                {a.text}{who}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
