import type { Availability, DiskForecast } from '../../api/types'

// One local calendar day: share of minutes with data, null when the server was not monitored that day yet.
export interface Day { start: number; percent: number | null }

const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime() }
const nextDay = (ms: number) => { const d = new Date(ms); d.setDate(d.getDate() + 1); return d.getTime() }

// Groups the minute counts per bucket into the last `count` local days (oldest first) and an overall share.
// The last minute is not expected yet (its snapshot may still be on the way).
// Buckets are 15 minutes, so each one lies within a single local day in every time zone.
export function dailyAvailability(a: Availability, count = 30): { days: Day[]; total: number | null } {
  const to = Date.parse(a.to) - 60_000
  const buckets = a.minutes_per_bucket.map(([h, n]) => [Date.parse(h), n] as const)
  // No stored minute at all (new server, agent never delivered): no share rather than 0 %.
  const since = buckets.length === 0 ? Infinity : Math.max(Date.parse(a.since), Date.parse(a.from))
  const first = startOfDay(to)
  const starts: number[] = [first]
  while (starts.length < count) { const d = new Date(starts[0]!); d.setDate(d.getDate() - 1); starts.unshift(d.getTime()) }
  let got = 0
  let expected = 0
  const days = starts.map((start) => {
    const end = nextDay(start)
    const minutes = Math.floor((Math.min(end, to) - Math.max(start, since)) / 60_000)
    if (minutes <= 0) return { start, percent: null }
    const n = Math.min(minutes, buckets.filter(([h]) => h >= start && h < end).reduce((s, [, m]) => s + m, 0))
    got += n
    expected += minutes
    return { start, percent: (n / minutes) * 100 }
  })
  return { days, total: expected > 0 ? (got / expected) * 100 : null }
}

// Tones for availability: at least 99 % fine, at least 95 % a warning, below that critical.
export const availabilityTone = (p: number) => (p >= 99 ? 'ok' : p >= 95 ? 'warn' : 'crit')

// Soonest full file system first; those without a date after them, by usage.
export const byUrgency = (list: DiskForecast[]) =>
  [...list].sort((a, b) => (a.days_until_full ?? Infinity) - (b.days_until_full ?? Infinity) || b.percent - a.percent)
