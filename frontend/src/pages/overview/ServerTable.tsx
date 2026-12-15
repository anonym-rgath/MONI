import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Alert, Server } from '../../api/types'
import { t } from '../../strings/en'
import { FILL } from '../../ui/fill'
import { StatusBadge } from '../../ui/StatusBadge'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { secondsSince, ago } from '../../ui/Time'
import { mutedUntil } from './Attention'
import { brauchtAufmerksamkeit, sortRows, state } from './urgency'
import { kind, MARKER } from './marker'
import { Sparkline } from './Sparkline'

// Thresholds of the default rules (migration 0004) for CPU, RAM, storage (percent) and temperature (°C)
const PERCENT = { warn: 75, crit: 85 }
const TEMPERATURE = { warn: 65, crit: 75 }
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

// bar: narrow bar (0–100 %) in the tier color (ui/fill); children: further decoration (sparkline). Both aria-hidden, the number stays text.
function Measurement({ value, unit, bounds, location, bar = false, children }: { value: number | null | undefined; unit: string; bounds: { warn: number; crit: number }; location?: string; bar?: boolean; children?: ReactNode }) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return <Cell><span className="text-muted">{t('card.noData')}</span></Cell>
  const tier = value >= bounds.crit ? 'crit' : value >= bounds.warn ? 'warn' : 'ok'
  const word = tier === 'crit' ? ` ${t('card.wordCritical')}` : tier === 'warn' ? ` ${t('card.wordWarning')}` : ''
  return (
    <Cell num>
      <span className="inline-flex items-center gap-2.5">
        {children}
        {bar && (
          <span aria-hidden="true" className="h-2 w-14 shrink-0 overflow-hidden rounded-full bg-track">
            <span className={`block h-full ${FILL[tier]}`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
          </span>
        )}
        <span title={location} className={tier === 'crit' ? 'text-crit-text' : tier === 'warn' ? 'text-warn-text' : ''}>{`${NUMBER.format(value)} ${unit}${word}`}</span>
        {location && <span className="sr-only">{` ${t('card.location', { location })}`}</span>}
      </span>
    </Cell>
  )
}

const FILTER = 'min-h-11 cursor-pointer rounded-lg px-3 text-meta font-medium text-muted sm:min-h-8 aria-pressed:bg-segment-on aria-pressed:text-text aria-pressed:shadow-[0_0_0_1px_var(--card-border),0_2px_6px_var(--raised-shadow)]'

// Design system "DataTable": Name always, four more by default; the rest on request.
const COLUMNS: Column[] = [
  { id: 'name', label: t('overview.colName'), required: true },
  { id: 'status', label: t('overview.colStatus') },
  { id: 'cpu', label: t('card.cpu') },
  { id: 'ram', label: t('card.ram') },
  { id: 'storage', label: t('card.storage') },
  { id: 'temperature', label: t('card.temperature') },
  { id: 'containers', label: t('overview.statContainers') },
  { id: 'lastSeen', label: t('overview.colLastSeen') },
]
const DEFAULTS = ['name', 'status', 'cpu', 'ram', 'storage']

export function ServerTable({ server, alerts, now, rangeMs }: { server: Server[]; alerts: Alert[]; now: number; rangeMs: number }) {
  const [problemsOnly, setProblemsOnly] = useState(false)
  const columns = useColumns('servers', COLUMNS, DEFAULTS)
  const sorted = sortRows(server, alerts, now)
  const problems = sorted.filter((s) => brauchtAufmerksamkeit(s, alerts))
  const rows = problemsOnly ? problems : sorted
  const header = COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label)
  const action = (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label={t('overview.filter')} className="flex gap-0.5 rounded-xl bg-surface-2 p-0.75 shadow-[inset_0_0_0_1px_var(--card-border)]">
        <button type="button" aria-pressed={!problemsOnly} onClick={() => setProblemsOnly(false)} className={FILTER}>{t('overview.filterAll', { n: sorted.length })}</button>
        <button type="button" aria-pressed={problemsOnly} onClick={() => setProblemsOnly(true)} className={FILTER}>{t('overview.filterProblems', { n: problems.length })}</button>
      </div>
      <ColumnPicker all={COLUMNS} columns={columns} />
    </div>
  )
  return (
    <Table id="server-h" title={t('overview.serverList')} header={header} action={action}>
      {rows.map((s) => {
        const z = state(s, alerts, now)
        const m = MARKER[z]
        const sm = s.summary
        const muted = mutedUntil(s, now)
        const latestAt = z === 'disabled' ? t('card.disabled')
          : muted ?? (s.last_seen ? ago(secondsSince(Date.parse(s.last_seen), now)) : t('card.neverSeen'))
        const container = sm?.containers_running != null && sm.containers_total != null ? `${sm.containers_running}/${sm.containers_total}` : null
        return (
          <tr key={s.id} className="border-b border-border last:border-b-0">
            <RowHeader>
              <Link to={`/server/${s.id}`} className="flex min-h-11 flex-col justify-center">
                <span>{s.name}</span>{' '}
                <span className="text-meta font-normal text-muted">{t(kind(s))}</span>
              </Link>
            </RowHeader>
            {columns.has('status') && <Cell><StatusBadge tone={m.tone}>{t(m.text)}</StatusBadge></Cell>}
            {columns.has('cpu') && <Measurement value={sm?.cpu_percent} unit="%" bounds={PERCENT}><Sparkline serverId={s.id} rangeMs={rangeMs} /></Measurement>}
            {columns.has('ram') && <Measurement value={sm?.memory_percent} unit="%" bounds={PERCENT} bar />}
            {columns.has('storage') && <Measurement value={sm?.filesystem_max?.percent} unit="%" bounds={PERCENT} location={sm?.filesystem_max?.mountpoint} bar />}
            {columns.has('temperature') && <Measurement value={sm?.temperature_max_c} unit="°C" bounds={TEMPERATURE} />}
            {columns.has('containers') && <Cell num>{container ?? <span className="text-muted">{t('card.noData')}</span>}</Cell>}
            {columns.has('lastSeen') && <Cell><span className="text-muted">{latestAt}</span></Cell>}
          </tr>
        )
      })}
    </Table>
  )
}
