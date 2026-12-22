import { useEffect, useId, useRef, useState } from 'react'
import { t } from '../strings/en'
import { Icon } from './Icon'

// A table column the person can show or hide (design system "DataTable": at most 5 default columns).
// required: always shown (the name column), never in the picker as an option to turn off.
export interface Column { id: string; label: string; required?: boolean }

const PANEL = 256 // panel width in px (w-64)
const PREFIX = 'moni.columns.' // comfort value, never a secret (D5)

function read(key: string, all: Column[], defaults: string[]): string[] {
  const known = new Set(all.map((c) => c.id))
  const required = all.filter((c) => c.required).map((c) => c.id)
  let stored: unknown = null
  try {
    stored = JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null')
  } catch {
    stored = null
  }
  const ids = Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string' && known.has(v)) : []
  const chosen = ids.length > 0 ? ids : defaults
  return all.map((c) => c.id).filter((id) => required.includes(id) || chosen.includes(id))
}

// Shown columns in table order, kept per table in localStorage; unknown or unreadable values fall back to the defaults.
export function useColumns(key: string, all: Column[], defaults: string[]) {
  const [shown, setShown] = useState(() => read(key, all, defaults))
  const save = (ids: string[]) => {
    const ordered = all.map((c) => c.id).filter((id) => ids.includes(id) || all.find((c) => c.id === id)?.required)
    setShown(ordered)
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(ordered))
    } catch {
      // storage full or blocked: the choice holds for this visit only
    }
  }
  return {
    shown,
    has: (id: string) => shown.includes(id),
    toggle: (id: string) => save(shown.includes(id) ? shown.filter((v) => v !== id) : [...shown, id]),
    reset: () => {
      setShown(all.filter((c) => c.required || defaults.includes(c.id)).map((c) => c.id))
      try {
        localStorage.removeItem(PREFIX + key)
      } catch {
        // nothing stored
      }
    },
  }
}

// Disclosure button with a checkbox list; Escape or a click outside closes it.
export function ColumnPicker({ all, columns }: { all: Column[]; columns: ReturnType<typeof useColumns> }) {
  const [open, setOpen] = useState(false)
  const [side, setSide] = useState<'left' | 'right'>('right')
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useId()
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus() } }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" aria-expanded={open} aria-controls={panel} onClick={() => {
          // anchor the panel to whichever edge of the button keeps it inside the viewport (buttons wrap on phones)
          const r = button.current?.getBoundingClientRect()
          if (r) setSide(r.left + PANEL <= window.innerWidth - 8 ? 'left' : 'right')
          setOpen(!open)
        }}
        className="feedback inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-control bg-surface px-3 text-meta font-medium hover:bg-track sm:min-h-9">
        <Icon name="list" size={16} />
        {t('columns.button')}
        <span className="num text-muted">{t('columns.count', { n: columns.shown.length, m: all.length })}</span>
      </button>
      {open && (
        <div id={panel} className={`pop absolute top-full z-20 mt-2 w-64 max-w-[calc(100vw-1rem)] rounded-2xl bg-surface p-3 ${side === 'left' ? 'left-0' : 'right-0'}`}>
          <fieldset className="m-0 border-0 p-0">
            <legend className="eyebrow mb-2 px-1 text-muted">{t('columns.legend')}</legend>
            <div className="grid grid-cols-2 gap-1">
              {all.map((c) => (
                <label key={c.id} className={`flex min-h-9 items-center gap-2 rounded-lg px-1.5 text-meta ${c.required ? 'text-muted' : 'feedback cursor-pointer hover:bg-track'}`}>
                  <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={columns.has(c.id)} disabled={c.required} onChange={() => columns.toggle(c.id)} />
                  {c.label}
                </label>
              ))}
            </div>
          </fieldset>
          <button type="button" onClick={columns.reset} className="feedback mt-2 min-h-9 w-full cursor-pointer rounded-lg text-meta font-medium text-text-2 hover:bg-track">
            {t('columns.reset')}
          </button>
        </div>
      )}
    </div>
  )
}
