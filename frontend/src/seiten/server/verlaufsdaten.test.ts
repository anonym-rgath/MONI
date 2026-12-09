import { describe, expect, test } from 'vitest'
import { kombiniere, zeitFormat } from './verlaufsdaten'

const SEKUNDE = new Date(2026, 11, 8, 12, 1, 7).getTime()
const daten = (spanneMs: number) => [{ ts: 0 }, { ts: spanneMs }]

describe('zeitFormat', () => {
  test('Bereiche über 24 h zeigen das Datum', () => {
    expect(zeitFormat(7 * 86_400_000, daten(86_400_000)).format(SEKUNDE)).toBe('12/8/26')
  })
  test('Spannen unter 15 Minuten zeigen Sekunden', () => {
    expect(zeitFormat(3_600_000, daten(300_000)).format(SEKUNDE)).toBe('12:01:07 PM')
  })
  test('längere Spannen innerhalb von 24 h zeigen nur Stunde und Minute', () => {
    expect(zeitFormat(86_400_000, daten(7_200_000)).format(SEKUNDE)).toBe('12:01 PM')
  })
})

describe('kombiniere', () => {
  const a = [{ ts: 1, avg: 10, max: 10 }, { ts: 2, avg: 20, max: 20 }]
  const b = [{ ts: 1, avg: 30, max: 30 }]
  test('kombiniere max und summe', () => {
    expect(kombiniere([a, b], 'max').map((p) => [p.ts, p.avg, p.max])).toEqual([[1, 30, 30], [2, 20, 20]])
    expect(kombiniere([b, a], 'summe').map((p) => [p.ts, p.avg, p.max])).toEqual([[1, 40, 40], [2, 20, 20]])
    expect(kombiniere([], 'summe')).toEqual([])
  })
})
