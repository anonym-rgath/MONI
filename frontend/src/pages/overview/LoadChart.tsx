import { useQueries } from '@tanstack/react-query'
import { memo, useId, useState } from 'react'
import { AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { CPU_METRIC, historyOptions } from '../../api/queries'
import type { Server } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { TimeRange } from '../../ui/TimeRange'
import { AXIS, COLORS, Areas, InfoBox, pattern } from '../server/chartParts'
import { combine, seriesPoints, seriesRate, timeFormat, merge, type Line } from '../server/historyData'

export const MAX_LINES = 8
// kind: how a server's series combine; net: cumulative counters, drawn as a rate.
const MEASUREMENTS = {
  cpu: { metrics: [CPU_METRIC], title: 'overview.chartTitle', text: 'card.cpu', kind: 'max', net: false },
  ram: { metrics: ['moni_host_memory_usage_percent'], title: 'overview.chartTitleRam', text: 'card.ram', kind: 'max', net: false },
  memory: { metrics: ['moni_filesystem_usage_percent'], title: 'overview.chartTitleStorage', text: 'card.storage', kind: 'max', net: false },
  net: { metrics: ['moni_network_receive_bytes', 'moni_network_transmit_bytes'], title: 'overview.chartTitleNetwork', text: 'card.network', kind: 'sum', net: true },
} as const
type MeasurementId = keyof typeof MEASUREMENTS
const HEIGHT = 260

// server already arrives sorted by urgency; only the first MAX_LINES are drawn.
type Props = { server: Server[]; rangeMs: number; rangeText: string }
// The overview ticks every second (age labels) and sorts anew, so `server` is a new array each time. Only the shown
// servers' ids and names reach the chart: redraw only when those or the range change.
export const sameLines = (a: Props, b: Props) =>
  a.rangeMs === b.rangeMs && a.rangeText === b.rangeText && a.server.length === b.server.length &&
  a.server.every((s, i) => i >= MAX_LINES || (s.id === b.server[i]!.id && s.name === b.server[i]!.name))

export const LoadChart = memo(function LoadChart({ server, rangeMs, rangeText }: Props) {
  const [measurement, setMeasurement] = useState<MeasurementId>('cpu')
  const fadeId = useId()
  const { metrics, title: titleKey, kind, net } = MEASUREMENTS[measurement]
  const title = t(titleKey)
  const fmt = (w: number) => (net ? `${formatValue(metrics[0], w)}/s` : formatValue(metrics[0], w))
  const shown = server.slice(0, MAX_LINES)
  const fetches = useQueries({ queries: shown.flatMap((s) => metrics.map((m) => historyOptions(s.id, m, undefined, rangeMs))) })
  // shortcut: sums all interfaces, bond/VLAN/tunnel count twice; if needed only primaryInterface per server
  const lines: Line[] = shown.map((s, i) => ({ name: s.name, points: combine(metrics.flatMap((_, j) => (fetches[i * metrics.length + j]?.data?.series ?? []).map((r) => { const p = seriesPoints(r.points); return net ? seriesRate(p) : p })), kind) })).filter((l) => l.points.length > 0)
  const data = merge(lines)
  const loading = fetches.some((q) => q.isPending)
  const rest = server.length - shown.length
  const time = timeFormat(rangeMs, data)
  const below = t('overview.chartSub', { range: rangeText })
  return (
    <section aria-labelledby="last-h" className="flex min-w-0 flex-1 flex-col gap-4 card p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h2 id="last-h" className="m-0 text-title font-semibold tracking-tight">{title}</h2>
          <p className="m-0 text-meta text-muted">{below}</p>
        </div>
        <TimeRange label={t('overview.metric')} value={measurement} onChoose={setMeasurement}
          options={(Object.keys(MEASUREMENTS) as MeasurementId[]).map((id) => ({ id, text: t(MEASUREMENTS[id].text) }))} />
      </div>
      {lines.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted">
          <ul aria-label={t('overview.legend')} className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
            {lines.map((l, i) => (
              <li key={i} className="flex items-center gap-2">
                <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke={COLORS[i % COLORS.length]} strokeWidth="2" strokeDasharray={pattern(i)} /></svg>
                {l.name}{' '}<span className="num text-text">{fmt(l.points.at(-1)!.avg)}</span>
              </li>
            ))}
          </ul>
          {rest > 0 && <p className="m-0">{t('overview.moreServers', { n: rest })}</p>}
        </div>
      )}
      {loading && lines.length === 0 && <p className="m-0 text-sm text-muted">{t('server.historyLoading')}</p>}
      {!loading && lines.length === 0 && <p className="m-0 text-sm text-muted">{t('server.noHistoryData')}</p>}
      {lines.length > 0 && (
        <div role="img" aria-label={`${title}, ${below}`}>
          <ResponsiveContainer width="100%" height={HEIGHT} initialDimension={{ width: 600, height: HEIGHT }}>
            <AreaChart data={data} accessibilityLayer={false} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" vertical={false} />
              <XAxis {...AXIS} dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => time.format(v)} />
              <YAxis {...AXIS} width={net ? 80 : 56} domain={net ? [0, 'auto'] : [0, 100]} tickFormatter={fmt} />
              <Tooltip content={<InfoBox format={(w) => fmt(w)} />} cursor={{ stroke: 'var(--text)', strokeOpacity: 0.18 }} />
              <Areas lines={lines} fadeId={fadeId} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}, sameLines)
