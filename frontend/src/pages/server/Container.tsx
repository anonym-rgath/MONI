import { Fragment, memo, useId, useState } from 'react'
import { Link } from 'react-router'
import type { Snapshot } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { EmptyState } from '../../ui/EmptyState'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { Icon } from '../../ui/Icon'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { duration } from '../../ui/Time'
import { Chart } from './Chart'
import { isNumber } from './Metrics'

type DockerContainer = NonNullable<Snapshot['containers']>[number]
const nv = t('server.nv')
const STATE: Record<string, StringKey> = { running: 'server.stateRunning', exited: 'server.stateExited', paused: 'server.statePaused', restarting: 'server.stateRestarting', created: 'server.stateCreated' }
const HEALTH: Record<string, StringKey> = { healthy: 'server.healthHealthy', unhealthy: 'server.healthUnhealthy', starting: 'server.healthStarting', none: 'server.healthNone', unknown: 'server.healthUnknown' }
const text = (w: Record<string, StringKey>, k: string | null | undefined, fallback: StringKey | null) => (k && w[k] ? t(w[k]) : (k ?? (fallback ? t(fallback) : nv)))
// Same severity as the built-in alert rules: stopped is critical, unhealthy a warning. Without a tone (none, created) plain text is enough.
const TONE: Record<string, Tone> = { running: 'ok', exited: 'crit', dead: 'crit', restarting: 'warn', paused: 'warn', healthy: 'ok', unhealthy: 'warn' }
const badge = (k: string | null | undefined, label: string) => (k && TONE[k] ? <StatusBadge tone={TONE[k]}>{label}</StatusBadge> : label)
const RANK: Record<Tone, number> = { crit: 0, warn: 1, ok: 2, neutral: 2 }
const rank = (c: DockerContainer) => Math.min(...[c.status, c.health].map((k) => RANK[TONE[k ?? ''] ?? 'neutral']))
// Design system "DataTable": Name always (with the history button), four more by default.
const COLUMNS: Column[] = [
  { id: 'name', label: t('server.colName'), required: true },
  { id: 'image', label: t('server.colImage') },
  { id: 'state', label: t('server.colState') },
  { id: 'health', label: t('server.colHealth') },
  { id: 'cpu', label: t('server.colCpu') },
  { id: 'ram', label: t('server.colRam') },
  { id: 'restarts', label: t('server.colRestarts') },
  { id: 'runningFor', label: t('server.colRunningFor') },
]
const DEFAULTS = ['name', 'state', 'health', 'cpu', 'ram']
const metricInfo = (metric: string, w: number | null | undefined) => (isNumber(w) ? formatValue(metric, w) : nv)

function HistoryRow({ id, c, serverId, rangeMs, span }: { id: string; c: DockerContainer; serverId: number; rangeMs: number; span: number }) {
  const name = c.name ?? ''
  const label = `name:${name}`
  return (
    <tr id={id} className="border-b border-border last:border-0">
      <Cell colSpan={span}>
        <dl className="m-0 mb-3 flex flex-wrap gap-x-8 gap-y-1 text-sm">
          {[
            [t('server.colImage'), c.image],
            [t('server.colId'), c.id],
            [t('server.colRunningFor'), isNumber(c.uptime_seconds) ? duration(c.uptime_seconds) : null],
            [t('server.colMemoryLimit'), isNumber(c.memory_limit_bytes) ? formatValue('moni_container_memory_usage_bytes', c.memory_limit_bytes) : null],
          ].filter((x): x is [string, string] => Boolean(x[1])).map(([k, v]) => (
            <div key={k} className="flex gap-2"><dt className="text-muted">{k}</dt><dd className="num m-0">{v}</dd></div>
          ))}
        </dl>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-4">
          <Chart serverId={serverId} rangeMs={rangeMs} title={t('server.chartContainerCpu', { name })} series={[{ metric: 'moni_container_cpu_usage_percent', label, name: t('server.colCpu'), format: (w) => formatValue('moni_container_cpu_usage_percent', w) }]} />
          <Chart serverId={serverId} rangeMs={rangeMs} title={t('server.chartContainerRam', { name })} series={[{ metric: 'moni_container_memory_usage_bytes', label, name: t('server.colRam'), format: (w) => formatValue('moni_container_memory_usage_bytes', w) }]} />
        </div>
      </Cell>
    </tr>
  )
}

// memo: the page's one-second tick (age labels) should not redraw the charts; the props are stable.
export const Container = memo(function Container({ serverId, snapshot, rangeMs, range, preview }: { serverId: number; snapshot: Snapshot | undefined; rangeMs: number; range?: string; preview?: number }) {
  const base = useId()
  const [isOpen, setIsOpen] = useState<ReadonlySet<string>>(new Set())
  const columns = useColumns('containers', COLUMNS, DEFAULTS)
  const all = (snapshot?.containers ?? []).toSorted((a, b) => rank(a) - rank(b)) // problems first; otherwise the agent's order
  const list = preview === undefined ? all : all.slice(0, preview)
  if (all.length === 0) {
    return <EmptyState text={snapshot?.docker?.reachable ? t('server.noContainers') : t('server.noDocker')} />
  }
  const toggle = (name: string) => setIsOpen((o) => { const n = new Set(o); if (!n.delete(name)) n.add(name); return n })
  return (
    <Table id="container-h" title={t('server.containers')} below={range}
      action={(
        <div className="flex flex-wrap items-center gap-3">
          {all.length > list.length && <Link to={`/server/${serverId}/containers`} className="text-meta font-medium underline underline-offset-3">{t('server.allContainers', { n: all.length })}</Link>}
          <ColumnPicker all={COLUMNS} columns={columns} />
        </div>
      )}
      header={COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label)}>
      {list.map((c, i) => {
        const name = c.name ?? `${i}`
        const row = `${base}-${i}`
        const expanded = isOpen.has(name)
        return (
          <Fragment key={name}>
            <tr className="border-b border-border last:border-0">
              <RowHeader>
                <span className="flex items-center gap-2">
                  <button type="button" aria-expanded={expanded} aria-controls={row} aria-label={t('server.historyOf', { name })} onClick={() => toggle(name)}
                    className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-text">
                    <Icon name="chev" size={16} className={`transition-transform ${expanded ? 'rotate-90' : ''}`} />
                  </button>
                  {name}
                </span>
              </RowHeader>
              {columns.has('image') && <Cell><span className="code text-meta">{c.image ?? nv}</span></Cell>}
              {columns.has('state') && <Cell>{badge(c.status, text(STATE, c.status, null))}</Cell>}
              {columns.has('health') && <Cell>{badge(c.health, text(HEALTH, c.health, 'server.healthNone'))}</Cell>}
              {columns.has('cpu') && <Cell num>{metricInfo('moni_container_cpu_usage_percent', c.cpu_percent)}</Cell>}
              {columns.has('ram') && <Cell num>{metricInfo('moni_container_memory_usage_bytes', c.memory_usage_bytes)}</Cell>}
              {columns.has('restarts') && <Cell num>{metricInfo('moni_container_restarts', c.restart_count)}</Cell>}
              {columns.has('runningFor') && <Cell num>{isNumber(c.uptime_seconds) ? duration(c.uptime_seconds) : nv}</Cell>}
            </tr>
            {expanded && <HistoryRow id={row} c={c} rangeMs={rangeMs} serverId={serverId} span={columns.shown.length} />}
          </Fragment>
        )
      })}
    </Table>
  )
})
