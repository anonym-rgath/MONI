import type { History } from '../../api/types'

export const SECTIONS = [
  { id: '1h', ms: 3_600_000 },
  { id: '24h', ms: 86_400_000 },
  { id: '7d', ms: 7 * 86_400_000 },
  { id: '30d', ms: 30 * 86_400_000 },
  { id: '1y', ms: 365 * 86_400_000 },
] as const
export type SectionId = (typeof SECTIONS)[number]['id']

export interface Point { ts: number; avg: number; max: number } // ts in ms
export interface Line { name: string; points: Point[] }

const amount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

// raw: [ts, value]; coarser resolutions: [ts, min, avg, max]. Gaps (null) are dropped.
export function seriesPoints(points: History['series'][number]['points']): Point[] {
  const out: Point[] = []
  for (const p of points) {
    const ts = Date.parse(p[0])
    const avg = p.length === 2 ? p[1] : p[2]
    const max = p.length === 2 ? p[1] : p[3]
    if (amount(avg) && amount(max) && Number.isFinite(ts)) out.push({ ts, avg, max })
  }
  return out
}

// Cumulative counters (seconds, bytes) to bytes/s. If the counter drops, it starts over (like Prometheus): the new reading counts as the increase.
export function rate(points: [number, number][]): { ts: number; bytes_je_s: number }[] {
  const out: { ts: number; bytes_je_s: number }[] = []
  for (let i = 1; i < points.length; i++) {
    const [t0, v0] = points[i - 1]!
    const [t1, v1] = points[i]!
    if (t1 > t0) out.push({ ts: t1, bytes_je_s: (v1 >= v0 ? v1 - v0 : v1) / (t1 - t0) })
  }
  return out
}

// Increase of a counter over the points; a drop counts the new reading (like rate()).
export const growth = (points: Point[]): number | undefined =>
  points.length < 2 ? undefined : points.slice(1).reduce((sum, p, i) => sum + (p.max >= points[i]!.max ? p.max - points[i]!.max : p.max), 0)

// Counters from history: rate from the largest value per time window (the counter rises, the maximum is the final reading).
export function seriesRate(points: Point[]): Point[] {
  return rate(points.map((p) => [p.ts / 1000, p.max])).map((r) => ({ ts: r.ts * 1000, avg: r.bytes_je_s, max: r.bytes_je_s }))
}

// Merge points with the same ts into one (maximum or sum of avg and max), sorted by ts.
export function combine(seriesList: Point[][], kind: 'max' | 'sum'): Point[] {
  const f = kind === 'max' ? Math.max : (a: number, b: number) => a + b
  const byTime = new Map<number, Point>()
  for (const p of seriesList.flat()) {
    const old = byTime.get(p.ts)
    byTime.set(p.ts, old ? { ts: p.ts, avg: f(old.avg, p.avg), max: f(old.max, p.max) } : p)
  }
  return [...byTime.values()].sort((a, b) => a.ts - b.ts)
}

export interface Row { ts: number; [line: string]: number }
export function merge(lines: Line[]): Row[] {
  const byTime = new Map<number, Row>()
  lines.forEach((l, i) => l.points.forEach((p) => {
    const z = byTime.get(p.ts) ?? { ts: p.ts }
    z[`l${i}`] = p.avg
    byTime.set(p.ts, z)
  }))
  return [...byTime.values()].sort((a, b) => a.ts - b.ts)
}

export const medium = (points: Point[]) => points.reduce((s, p) => s + p.avg, 0) / points.length
export const peak = (points: Point[]) => Math.max(...points.map((p) => p.max))

// Axis format: date for ranges over 24 h, seconds for data spans under 15 minutes (otherwise the same time appears several times), otherwise hh:mm.
export function timeFormat(rangeMs: number, data: { ts: number }[]): Intl.DateTimeFormat {
  const span = data.length > 1 ? data.at(-1)!.ts - data[0]!.ts : 0
  return new Intl.DateTimeFormat(undefined, rangeMs > 86_400_000 ? { dateStyle: 'short' } : span < 900_000 ? { timeStyle: 'medium' } : { timeStyle: 'short' })
}
