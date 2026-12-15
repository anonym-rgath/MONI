import { t } from '../strings/en'

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
export const FILL = { ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit' } as const
const TEXT = { ok: 'text-text', warn: 'text-warn-text', crit: 'text-crit-text' } as const

export interface Bounds { warn: number; crit: number; max: number } // max: value at which the bar is full

// One metric as a row of a <dl>: name, decorative bar, number (with a word for warning or critical).
// If the value is missing or not a number, it reads "no data" and the bar stays empty.
export function Bar({ name, value, unit, bounds }: { name: string; value: number | null | undefined; unit: string; bounds: Bounds }) {
  const present = typeof value === 'number' && Number.isFinite(value)
  const tier = !present ? 'ok' : value >= bounds.crit ? 'crit' : value >= bounds.warn ? 'warn' : 'ok'
  const word = tier === 'crit' ? ` ${t('card.wordCritical')}` : tier === 'warn' ? ` ${t('card.wordWarning')}` : ''
  const width = present ? Math.min(100, Math.max(0, (value / bounds.max) * 100)) : 0
  return (
    <div className="grid grid-cols-[minmax(84px,max-content)_minmax(40px,1fr)_auto] items-center gap-2.5 text-sm">
      <dt className="max-w-40 truncate text-muted" title={name}>{name}</dt>
      <dd aria-hidden="true" className="m-0 h-2 overflow-hidden rounded-full bg-track">
        <span className={`block h-full rounded-full ${FILL[tier]}`} style={{ width: `${width}%` }} />
      </dd>
      <dd className={`num m-0 text-right ${present ? TEXT[tier] : 'text-muted'}`}>{present ? `${NUMBER.format(value)} ${unit}${word}` : t('card.noData')}</dd>
    </div>
  )
}
