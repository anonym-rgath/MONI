import { expect, test } from 'vitest'
import { COLORS, pattern } from './chartParts'
import { MAX_LINES } from '../overview/LoadChart'

test('color and dash pattern are unique for each line of the load chart (D11)', () => {
  const combos = Array.from({ length: MAX_LINES }, (_, i) => `${COLORS[i % COLORS.length]}|${pattern(i) ?? ''}`)
  expect(new Set(combos).size).toBe(MAX_LINES)
})
