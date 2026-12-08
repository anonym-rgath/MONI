import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { sitzungAdmin } from '../../test/fixtures'
import { zeigeApp } from '../../test/render'
import { server, sitzungAntwort } from '../../test/server'

// Der Reiter Sicherheit wirft beim Rendern, Konto und die übrigen Reiter bleiben echt.
vi.mock('./ZweiFaktorKonto', () => ({ ZweiFaktorKonto: () => { throw new Error('kaputt') } }))

test('Renderfehler eines Konto-Reiters: Kopf und Reiter bleiben, Reiterwechsel erholt sich', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(sitzungAntwort(sitzungAdmin))
  zeigeApp('/konto/sicherheit')
  expect(await screen.findByRole('alert')).toHaveTextContent('Diese Seite konnte nicht geladen werden.')
  expect(screen.getByRole('heading', { level: 1, name: 'Konto' })).toBeInTheDocument()
  const reiter = screen.getByRole('navigation', { name: 'Bereiche des Kontos' })
  await userEvent.setup().click(within(reiter).getByRole('link', { name: 'Persönliche Daten' }))
  expect(await screen.findByRole('region', { name: 'Profil' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  vi.mocked(console.error).mockRestore()
})
