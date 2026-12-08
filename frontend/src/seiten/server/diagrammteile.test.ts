import { expect, test } from 'vitest'
import { FARBEN, muster } from './diagrammteile'
import { MAX_LINIEN } from '../uebersicht/Lastdiagramm'

test('Farbe und Strichmuster sind für jede Linie des Lastdiagramms eindeutig (D11)', () => {
  const kombis = Array.from({ length: MAX_LINIEN }, (_, i) => `${FARBEN[i % FARBEN.length]}|${muster(i) ?? ''}`)
  expect(new Set(kombis).size).toBe(MAX_LINIEN)
})
