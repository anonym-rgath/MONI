import { useQueries } from '@tanstack/react-query'
import { useId } from 'react'
import { AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useRules, historyOptions } from '../../api/queries'
import type { Rule } from '../../api/types'
import { t } from '../../strings/en'
import { labelText } from '../../strings/metrics'
import { Notice } from '../../ui/Notice'
import { errorText } from '../../ui/Messages'
import { AXIS, COLORS, Areas, InfoBox, pattern } from './chartParts'
import { type Line, medium, seriesPoints, seriesRate, peak, timeFormat, merge } from './historyData'

export interface ChartSeries {
  metric: string
  label?: string // "key:value" as in the API
  name: string
  counter?: boolean // cumulative: drawn in the chart as a rate per second
  format: (value: number) => string
}

const HEIGHT = 240 // design system: a chart gets at least 240 px plot height

// Own legend instead of Recharts': color and dash pattern like the line, not only color (D11).
function Legend({ names }: { names: string[] }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm text-muted">
      {names.map((n, i) => (
        <li key={i} className="flex items-center gap-2">
          <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke={COLORS[i % COLORS.length]} strokeWidth="2" strokeDasharray={pattern(i)} /></svg>
          {n}
        </li>
      ))}
    </ul>
  )
}

// Threshold from the active rule (only func "value", upper threshold) that applies to this server and this series:
// label_filter must match the labels of the series. Server rule before global; warning before critical.
function threshold(rules: Rule[] | undefined, metric: string, serverId: number, labels: Record<string, string>): { value: number; kind: 'server.thresholdWarning' | 'server.thresholdCritical' } | null {
  const matching = (rules ?? []).filter((r) => r.enabled && r.func === 'value' && r.metric === metric && (r.server_id === null || r.server_id === serverId)
    && (r.op === '>' || r.op === '>=') && Object.entries(r.label_filter).every(([k, v]) => labels[k] === v))
  const r = matching.find((x) => x.server_id === serverId) ?? matching[0]
  if (!r) return null
  if (r.warning !== null) return { value: r.warning, kind: 'server.thresholdWarning' }
  return r.critical !== null ? { value: r.critical, kind: 'server.thresholdCritical' } : null
}

const parseLabel = (l: string | undefined): Record<string, string> => { const [k, ...v] = (l ?? '').split(':'); return k ? { [k]: v.join(':') } : {} }

// optional: without data in the time range the chart is left out entirely (e.g. temperature without a sensor) instead of an empty tile
export function Chart({ serverId, title, series, rangeMs, optional = false }: { serverId: number; title: string; series: ChartSeries[]; rangeMs: number; optional?: boolean }) {
  const rules = useRules()
  const fadeId = useId()
  const fetches = useQueries({ queries: series.map((r) => historyOptions(serverId, r.metric, r.label, rangeMs)) })
  const error = fetches.find((q) => q.error)?.error
  const loading = fetches.some((q) => q.isPending) && !error

  const lines: (Line & { format: ChartSeries['format']; labels: Record<string, string> })[] = fetches.flatMap((q, i) => {
    const r = series[i]!
    const seriesList = q.data?.series ?? []
    return seriesList.map((s) => {
      const points = seriesPoints(s.points)
      return { name: seriesList.length > 1 ? (s.labels.zone ?? labelText(s.labels)) : r.name, points: r.counter ? seriesRate(points) : points, format: r.format, labels: { ...parseLabel(r.label), ...s.labels } }
    })
  }).filter((l) => l.points.length > 0)
  const rule = lines[0] ? threshold(rules.data, series[0]!.metric, serverId, lines[0].labels) : null
  const bound = rule?.value ?? null
  const fmt = series[0]!.format

  const named = series.length > 1 || lines.length > 1
  const parts = lines.map((l) => t(named ? 'server.avgPeakNamed' : 'server.avgPeak', { name: l.name, avg: l.format(medium(l.points)), max: l.format(peak(l.points)) }))
  if (bound !== null && lines.length > 0) {
    parts.push(t(Math.max(...lines.map((l) => peak(l.points))) >= bound ? 'server.thresholdExceeded' : 'server.thresholdNotReached', { kind: t(rule!.kind), value: fmt(bound) }))
  }
  const overviewSummary = parts.join('; ')
  const data = merge(lines)
  const time = timeFormat(rangeMs, data)
  const latest = lines[0]?.points.at(-1)
  if (optional && !loading && !error && lines.length === 0) return null

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-4 card p-5">
      <figcaption className="flex flex-col gap-1">
        <h3 className="m-0 text-title font-semibold tracking-tight">{title}</h3>
        {error && <Notice kind="error">{errorText(error)}</Notice>}
        {loading && <p className="m-0 text-sm text-muted">{t('server.historyLoading')}</p>}
        {!loading && (overviewSummary || !error) && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {latest && <p className="num m-0 text-[1.375rem] leading-tight font-medium tracking-tight">{named && <span className="mr-2 text-sm font-normal text-muted">{lines[0]!.name}</span>}{lines[0]!.format(latest.avg)}</p>}
            <p className="num m-0 text-meta text-muted">{overviewSummary || t('server.noHistoryData')}</p>
          </div>
        )}
      </figcaption>
      {lines.length > 0 && (
        <div role="img" aria-label={`${title}. ${overviewSummary}`}>
          <ResponsiveContainer width="100%" height={HEIGHT} initialDimension={{ width: 600, height: HEIGHT }}>
            <AreaChart data={data} accessibilityLayer={false} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" vertical={false} />
              <XAxis {...AXIS} dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => time.format(v)} />
              <YAxis {...AXIS} width={80} domain={[0, (m: number) => Math.max(m, bound ?? 0)]} tickFormatter={(v: number) => fmt(v)} />
              <Tooltip content={<InfoBox format={(w, i) => lines[i]!.format(w)} />} cursor={{ stroke: 'var(--text)', strokeOpacity: 0.18 }} />
              {bound !== null && (
                <ReferenceLine y={bound} stroke="var(--warn-text)" strokeDasharray="6 5" strokeWidth={1.5} label={{ value: t('server.thresholdLine', { kind: t(rule!.kind), value: fmt(bound) }), position: 'insideTopRight', fill: 'var(--warn-text)', fontSize: 12, fontWeight: 500 }} />
              )}
              <Areas lines={lines} fadeId={fadeId} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      {lines.length > 1 && <Legend names={lines.map((l) => l.name)} />}
    </figure>
  )
}
