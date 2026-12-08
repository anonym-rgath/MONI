import { describe, expect, test } from 'vitest'
import { zeitFormat } from './verlaufsdaten'

const SEKUNDE = new Date(2026, 11, 8, 12, 1, 7).getTime()
const daten = (spanneMs: number) => [{ ts: 0 }, { ts: spanneMs }]

describe('zeitFormat', () => {
  test('Bereiche über 24 h zeigen das Datum', () => {
    expect(zeitFormat(7 * 86_400_000, daten(86_400_000)).format(SEKUNDE)).toBe('08.12.26')
  })
  test('Spannen unter 15 Minuten zeigen Sekunden', () => {
    expect(zeitFormat(3_600_000, daten(300_000)).format(SEKUNDE)).toBe('12:01:07')
  })
  test('längere Spannen innerhalb von 24 h zeigen nur Stunde und Minute', () => {
    expect(zeitFormat(86_400_000, daten(7_200_000)).format(SEKUNDE)).toBe('12:01')
  })
})
