import { describe, expect, it } from 'vitest'
import { serverNas, serverOne, serverPi } from '../../test/fixtures'
import { MAX_LINES, sameLines } from './LoadChart'

const props = (server = [serverOne, serverPi], rangeMs = 86_400_000) => ({ server, rangeMs, rangeText: 'last 24 h' })

describe('LoadChart redraw check', () => {
  it('skips a redraw for a new array with the same servers (one-second tick)', () => {
    expect(sameLines(props(), props([{ ...serverOne, last_seen: 'later' }, { ...serverPi }]))).toBe(true)
  })

  it('redraws when order, names, count or range change', () => {
    expect(sameLines(props(), props([serverPi, serverOne]))).toBe(false)
    expect(sameLines(props(), props([{ ...serverOne, name: 'renamed' }, serverPi]))).toBe(false)
    expect(sameLines(props(), props([serverOne, serverPi, serverNas]))).toBe(false)
    expect(sameLines(props(), props(undefined, 3_600_000))).toBe(false)
  })

  it('ignores order changes beyond the drawn lines', () => {
    const many = Array.from({ length: MAX_LINES + 2 }, (_, i) => ({ ...serverOne, id: i + 1, name: `s${i}` }))
    const swapped = [...many.slice(0, MAX_LINES), many[MAX_LINES + 1]!, many[MAX_LINES]!]
    expect(sameLines(props(many), props(swapped))).toBe(true)
  })
})
