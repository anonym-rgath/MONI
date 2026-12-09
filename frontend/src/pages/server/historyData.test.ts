import { describe, expect, test } from 'vitest'
import { combine, timeFormat } from './historyData'

const SECOND = new Date(2026, 11, 8, 12, 1, 7).getTime()
const data = (spanMs: number) => [{ ts: 0 }, { ts: spanMs }]

describe('timeFormat', () => {
  test('ranges over 24 h show the date', () => {
    expect(timeFormat(7 * 86_400_000, data(86_400_000)).format(SECOND)).toBe('12/8/26')
  })
  test('spans under 15 minutes show seconds', () => {
    expect(timeFormat(3_600_000, data(300_000)).format(SECOND)).toBe('12:01:07 PM')
  })
  test('longer spans within 24 h show only hour and minute', () => {
    expect(timeFormat(86_400_000, data(7_200_000)).format(SECOND)).toBe('12:01 PM')
  })
})

describe('combine', () => {
  const a = [{ ts: 1, avg: 10, max: 10 }, { ts: 2, avg: 20, max: 20 }]
  const b = [{ ts: 1, avg: 30, max: 30 }]
  test('combine max and sum', () => {
    expect(combine([a, b], 'max').map((p) => [p.ts, p.avg, p.max])).toEqual([[1, 30, 30], [2, 20, 20]])
    expect(combine([b, a], 'sum').map((p) => [p.ts, p.avg, p.max])).toEqual([[1, 40, 40], [2, 20, 20]])
    expect(combine([], 'sum')).toEqual([])
  })
})
