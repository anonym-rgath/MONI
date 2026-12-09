import { describe, expect, test } from 'vitest'
import { dauer, vor } from './Time'

describe('Time', () => {
  test.each([[5, '5 s'], [59, '59 s'], [60, '1 min'], [720, '12 min'], [3600, '1 h'], [7200, '2 h'], [86400, '1 day'], [3 * 86400, '3 days']])('%i s -> %s', (s, text) => {
    expect(dauer(s)).toBe(text)
  })
  test('vor, negative Werte (Uhrenabweichung) werden zu 0 s', () => {
    expect(vor(720)).toBe('12 min ago')
    expect(vor(-5)).toBe('0 s ago')
  })
})
