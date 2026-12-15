import { afterEach, describe, expect, test, vi } from 'vitest'
import { byUrgency, dailyAvailability } from './insightData'
import type { DiskForecast } from '../../api/types'

afterEach(() => vi.useRealTimers())

// Local midnight n days before the given local date, as ISO.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).toISOString()
// Four full 15-minute buckets per hour, `minutes` each.
const quarters = (y: number, m: number, d: number, h: number, minutes = 15) => [0, 15, 30, 45].map((q) => [local(y, m, d, h, q), minutes] as [string, number])

describe('dailyAvailability', () => {
  test('groups hours into local days; days before `since` are not monitored', () => {
    const a = {
      from: local(2026, 11, 1), to: local(2026, 11, 4, 12), since: local(2026, 11, 3),
      bucket_seconds: 900,
      minutes_per_bucket: [
        ...Array.from({ length: 24 }, (_, h) => quarters(2026, 11, 3, h)).flat(),
        ...Array.from({ length: 12 }, (_, h) => quarters(2026, 11, 4, h, h === 5 ? 0 : 15)).flat(),
      ],
    }
    const { days, total } = dailyAvailability(a, 4)
    expect(days.map((d) => new Date(d.start).getDate())).toEqual([1, 2, 3, 4])
    expect(days[0]!.percent).toBeNull()
    expect(days[1]!.percent).toBeNull()
    expect(days[2]!.percent).toBe(100)
    // 4 Nov: 11:59 expected (last minute excluded), 11 full hours = 660 minutes
    expect(days[3]!.percent).toBeCloseTo((660 / 719) * 100, 5)
    expect(total).toBeCloseTo(((1440 + 660) / (1440 + 719)) * 100, 5)
  })

  test('never above 100 % and no total without monitored time', () => {
    const over = dailyAvailability({ from: local(2026, 11, 4), to: local(2026, 11, 4, 1), since: local(2026, 11, 4), bucket_seconds: 900, minutes_per_bucket: quarters(2026, 11, 4, 0, 20) }, 1)
    expect(over.days[0]!.percent).toBe(100)
    const none = dailyAvailability({ from: local(2026, 11, 4), to: local(2026, 11, 4, 1), since: local(2026, 11, 5), bucket_seconds: 900, minutes_per_bucket: [] }, 2)
    expect(none.total).toBeNull()
  })
})

test('a bucket at a half-hour local midnight belongs to the new day (offsets like +05:30)', () => {
  // whatever the test machine's zone: a bucket starting exactly at local midnight counts for that day only
  const a = { from: local(2026, 11, 3), to: local(2026, 11, 4, 0, 46), since: local(2026, 11, 4), bucket_seconds: 900,
    minutes_per_bucket: [[local(2026, 11, 3, 23, 45), 15], ...quarters(2026, 11, 4, 0).slice(0, 3)] as [string, number][] }
  const { days } = dailyAvailability(a, 2)
  expect(days[0]!.percent).toBeNull()
  expect(days[1]!.percent).toBe(100)
})

test('byUrgency: soonest full first, then by usage', () => {
  const f = (mountpoint: string, days: number | null, percent: number) => ({ mountpoint, days_until_full: days, percent }) as DiskForecast
  expect(byUrgency([f('/a', null, 90), f('/b', 40, 10), f('/c', 5, 20), f('/d', null, 95)]).map((x) => x.mountpoint)).toEqual(['/c', '/b', '/d', '/a'])
})
