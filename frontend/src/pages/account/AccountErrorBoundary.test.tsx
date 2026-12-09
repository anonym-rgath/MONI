import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { sessionAdmin } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { server, sessionResponse } from '../../test/server'

// The Security tab throws on render, the account and the other tabs stay real.
vi.mock('./AccountTwoFactor', () => ({ AccountTwoFactor: () => { throw new Error('kaputt') } }))

test('render error of an account tab: header and tabs stay, switching tabs recovers', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(sessionResponse(sessionAdmin))
  showApp('/konto/sicherheit')
  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded.')
  expect(screen.getByRole('heading', { level: 1, name: 'Account' })).toBeInTheDocument()
  const tab = screen.getByRole('navigation', { name: 'Account sections' })
  await userEvent.setup().click(within(tab).getByRole('link', { name: 'Personal details' }))
  expect(await screen.findByRole('region', { name: 'Profile' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  vi.mocked(console.error).mockRestore()
})
