import { memo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CPU_METRIC, historyOptions } from '../../api/queries'
import { seriesPoints } from '../server/historyData'

const B = 96
const H = 28

// Decoration (aria-hidden): the number is text in the cell. Fixed scale 0–100 % so curves stay comparable.
// memo: the table ticks every second, the curve only changes with new history data.
export const Sparkline = memo(function Sparkline({ serverId, rangeMs }: { serverId: number; rangeMs: number }) {
  const { data } = useQuery(historyOptions(serverId, CPU_METRIC, undefined, rangeMs))
  const points = seriesPoints(data?.series[0]?.points ?? [])
  const first = points[0]
  const latest = points.at(-1)
  if (points.length < 2 || !first || !latest) return null // a single point makes no curve
  // x by timestamp so gaps (agent offline) keep their real duration, as in the large chart
  const t0 = first.ts
  const span = latest.ts - t0 || 1
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${(((p.ts - t0) / span) * B).toFixed(1)} ${(H - 1 - (Math.min(100, Math.max(0, p.avg)) / 100) * (H - 2)).toFixed(1)}`).join(' ')
  return (
    <svg width={B} height={H} viewBox={`0 0 ${B} ${H}`} aria-hidden="true" className="shrink-0">
      <path d={d} fill="none" stroke="var(--data-1)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
})
