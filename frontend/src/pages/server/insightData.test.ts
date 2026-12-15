import { afterEach, describe, expect, test, vi } from 'vitest'
import { byUrgency, dailyAvailability } from './insightData'
import type { DiskForecast } from '../../api/types'

afterEach(() => vi.useRealTimers())

// Local midnight n days before the given local date, as ISO.
const local = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).toISOString()

describe('dailyAvailability', () => {
  test('groups hours into local days; days before `since` are not monitored', () => {
    const a = {
      from: local(2026, 11, 1), to: local(2026, 11, 4, 12), since: local(2026, 11, 3),
      minutes_per_hour: [
        ...Array.from({ length: 24 }, (_, h) => [local(2026, 11, 3, h), 60] as [string, number]),
        ...Array.from({ length: 12 }, (_, h) => [local(2026, 11, 4, h), h === 5 ? 0 : 60] as [string, number]),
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
    const over = dailyAvailability({ from: local(2026, 11, 4), to: local(2026, 11, 4, 1), since: local(2026, 11, 4), minutes_per_hour: [[local(2026, 11, 4), 60]] }, 1)
    expect(over.days[0]!.percent).toBe(100)
    const none = dailyAvailability({ from: local(2026, 11, 4), to: local(2026, 11, 4, 1), since: local(2026, 11, 5), minutes_per_hour: [] }, 2)
    expect(none.total).toBeNull()
  })
})

test('byUrgency: soonest full first, then by usage', () => {
  const f = (mountpoint: string, days: number | null, percent: number) => ({ mountpoint, days_until_full: days, percent }) as DiskForecast
  expect(byUrgency([f('/a', null, 90), f('/b', 40, 10), f('/c', 5, 20), f('/d', null, 95)]).map((x) => x.mountpoint)).toEqual(['/c', '/b', '/d', '/a'])
})
