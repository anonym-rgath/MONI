import { Fragment, memo, useId, useState } from 'react'
import { Link } from 'react-router'
import type { Snapshot } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { EmptyState } from '../../ui/EmptyState'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { duration } from '../../ui/Time'
import { Chart } from './Chart'
import { isNumber } from './Metrics'

type DockerContainer = NonNullable<Snapshot['containers']>[number]
const nv = t('server.nv')
const STATE: Record<string, StringKey> = { running: 'server.stateRunning', exited: 'server.stateExited', paused: 'server.statePaused', restarting: 'server.stateRestarting', created: 'server.stateCreated' }
const HEALTH: Record<string, StringKey> = { healthy: 'server.healthHealthy', unhealthy: 'server.healthUnhealthy', starting: 'server.healthStarting', none: 'server.healthNone', unknown: 'server.healthUnknown' }
const text = (w: Record<string, StringKey>, k: string | null | undefined, fallback: StringKey | null) => (k && w[k] ? t(w[k]) : (k ?? (fallback ? t(fallback) : nv)))
const metricInfo = (metric: string, w: number | null | undefined) => (isNumber(w) ? formatValue(metric, w) : nv)

function HistoryRow({ id, c, serverId, rangeMs }: { id: string; c: DockerContainer; serverId: number; rangeMs: number }) {
  const name = c.name ?? ''
  const label = `name:${name}`
  return (
    <tr id={id} className="border-b border-border bg-bg last:border-0">
      <Cell colSpan={9}>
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
  const all = snapshot?.containers ?? []
  const list = preview === undefined ? all : all.slice(0, preview)
  if (all.length === 0) {
    return <EmptyState text={snapshot?.docker?.reachable ? t('server.noContainers') : t('server.noDocker')} />
  }
  const toggle = (name: string) => setIsOpen((o) => { const n = new Set(o); if (!n.delete(name)) n.add(name); return n })
  return (
    <Table id="container-h" title={t('server.containers')} below={range}
      action={all.length > list.length && <Link to={`/server/${serverId}/containers`} className="text-sm text-accent underline underline-offset-3">{t('server.allContainers', { n: all.length })}</Link>} header={[t('server.colHistory'), t('server.colName'), t('server.colImage'), t('server.colState'), t('server.colHealth'), t('server.colCpu'), t('server.colRam'), t('server.colRestarts'), t('server.colRunningFor')]}>
      {list.map((c, i) => {
        const name = c.name ?? `${i}`
        const row = `${base}-${i}`
        const expanded = isOpen.has(name)
        return (
          <Fragment key={name}>
            <tr className="border-b border-border last:border-0">
              <Cell>
                <button type="button" aria-expanded={expanded} aria-controls={row} aria-label={t('server.historyOf', { name })} onClick={() => toggle(name)}
                  className="min-h-9 min-w-9 cursor-pointer rounded-lg border border-control text-sm"><span aria-hidden="true">{expanded ? '−' : '+'}</span></button>
              </Cell>
              <RowHeader>{name}</RowHeader>
              <Cell>{c.image ?? nv}</Cell>
              <Cell>{text(STATE, c.status, null)}</Cell>
              <Cell>{text(HEALTH, c.health, 'server.healthNone')}</Cell>
              <Cell num>{metricInfo('moni_container_cpu_usage_percent', c.cpu_percent)}</Cell>
              <Cell num>{metricInfo('moni_container_memory_usage_bytes', c.memory_usage_bytes)}</Cell>
              <Cell num>{metricInfo('moni_container_restarts', c.restart_count)}</Cell>
              <Cell num>{isNumber(c.uptime_seconds) ? duration(c.uptime_seconds) : nv}</Cell>
            </tr>
            {expanded && <HistoryRow id={row} c={c} rangeMs={rangeMs} serverId={serverId} />}
          </Fragment>
        )
      })}
    </Table>
  )
})
