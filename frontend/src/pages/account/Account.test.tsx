import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Session } from '../../api/types'
import { sessionAdmin } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'

const SECRET = 'JBSWY3DPEHPK3PXP'
const URI = `otpauth://totp/Moni:robin@example.test?secret=${SECRET}&issuer=Moni`
const CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333']
const NEW = ['neu1-1111', 'neu2-2222']

interface Call { path: string; body: unknown }
const calls: Call[] = []
const sentTo = (path: string) => calls.filter((a) => a.path === path)
function post(path: string, response: (body: unknown) => Response) {
  server.use(http.post(`${BASE}${path}`, async ({ request }) => {
    const body: unknown = await request.json().catch(() => null)
    calls.push({ path, body })
    return response(body)
  }))
}
let qc: QueryClient
function QcProbe() {
  const client = useQueryClient()
  useEffect(() => { qc = client }, [client])
  return null
}
async function show(s: Session = sessionAdmin, path = '/konto/sicherheit') {
  calls.length = 0
  server.use(sessionResponse(s))
  const r = showApp(path, <QcProbe />)
  await screen.findByRole('heading', { level: 1, name: 'Account' })
  return r
}
const location = () => screen.getByTestId('location').textContent
const twoFactor = () => screen.getByRole('region', { name: 'Two-factor authentication' })

async function enterCode(user: ReturnType<typeof userEvent.setup>, label: RegExp | string, value: string, button: string) {
  await user.type(await screen.findByLabelText(label), value)
  await user.click(screen.getByRole('button', { name: button }))
}

describe('Account', () => {
  test('tabs, profile, title; the sidebar user block leads here', async () => {
    await show(sessionAdmin, '/konto')
    expect(document.title).toBe('Account – Moni')
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
    const tab = screen.getByRole('navigation', { name: 'Account sections' })
    expect(within(tab).getByRole('link', { name: 'Personal details' })).toHaveAttribute('aria-current', 'page')
    expect(within(tab).getByRole('link', { name: 'Security' })).toHaveAttribute('href', '/konto/sicherheit')
    expect(within(tab).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/konto/einstellungen')
    const profile = screen.getByRole('region', { name: 'Profile' })
    expect(within(profile).getByText('Robin')).toBeInTheDocument()
    expect(within(profile).getByText('robin@example.test')).toBeInTheDocument()
    const access = screen.getByRole('region', { name: 'Access' })
    expect(within(access).getByText('Admin')).toBeInTheDocument()
    expect(within(access).getByText('Local account')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Robin · Admin' })).toHaveAttribute('href', '/konto')
  })

  test('change authenticator asks for the current code first', async () => {
    const user = userEvent.setup()
    post('/auth/totp/setup', () => HttpResponse.json({ secret: SECRET, otpauth_uri: URI }))
    post('/auth/totp/confirm', () => HttpResponse.json({ recovery_codes: NEW }))
    await show()
    await user.click(screen.getByRole('button', { name: 'Change authenticator' }))
    // step 1: only the current code, no secret yet, no setup call
    expect(await screen.findByLabelText('Current code from the app')).toBeInTheDocument()
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    expect(sentTo('/auth/totp/setup')).toHaveLength(0)

    await user.type(screen.getByLabelText('Current code from the app'), '123456')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    // steps 2 and 3: QR, secret, new code
    expect(await screen.findByText(SECRET)).toBeInTheDocument()
    expect(sentTo('/auth/totp/setup')[0]?.body).toEqual({ current_code: '123456' })
    expect(await screen.findByRole('img', { name: /QR code/ })).toBeInTheDocument()
    await user.type(screen.getByLabelText('Code from the app'), '654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    // step 4: new recovery codes
    expect(await screen.findByText(NEW[0]!)).toBeInTheDocument()
    expect(sentTo('/auth/totp/confirm')[0]?.body).toEqual({ code: '654321' })
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    await user.click(screen.getByLabelText('I have stored the codes safely'))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    // back in the overview: nothing one-time left in the DOM or cache
    expect(await screen.findByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SECRET)
    expect(document.body.textContent).not.toContain(NEW[0])
    expect(document.querySelector('img[src^="data:"]')).toBeNull()
    expect(qc.getMutationCache().getAll()).toHaveLength(0)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(SECRET)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(NEW[0])
  })

  test('a wrong current code when changing shows the error text and does not sign out', async () => {
    const user = userEvent.setup()
    post('/auth/totp/setup', () => problem(401, 'Sign-in failed', 'sign_in_failed'))
    await show()
    await user.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await enterCode(user, 'Current code from the app', '000000', 'Continue')
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe('/konto/sicherheit')
    expect(screen.getByLabelText('Current code from the app')).toBeInTheDocument()
  })

  test('cancel in any step leads to the overview and discards the secret', async () => {
    const user = userEvent.setup()
    post('/auth/totp/setup', () => HttpResponse.json({ secret: SECRET, otpauth_uri: URI }))
    await show()
    await user.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await enterCode(user, 'Current code from the app', '123456', 'Continue')
    await screen.findByText(SECRET)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SECRET)
  })

  test('new recovery codes warn that the old ones become invalid and appear once', async () => {
    const user = userEvent.setup()
    post('/account/recovery-codes', () => HttpResponse.json({ recovery_codes: CODES }))
    await show()
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    expect(screen.getByText('The old codes become invalid.')).toBeInTheDocument()
    expect(screen.queryByText(CODES[0]!)).not.toBeInTheDocument()
    await enterCode(user, 'Current code from the app', '123456', 'Generate codes')
    for (const c of CODES) expect(await screen.findByText(c)).toBeInTheDocument()
    expect(sentTo('/account/recovery-codes')[0]?.body).toEqual({ code: '123456' })
    await user.click(screen.getByLabelText('I have stored the codes safely'))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('button', { name: 'Generate new recovery codes' })
    expect(document.body.textContent).not.toContain(CODES[0])
    expect(qc.getMutationCache().getAll()).toHaveLength(0)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(CODES[0])
  })

  test('a wrong code for the recovery codes stays signed in', async () => {
    const user = userEvent.setup()
    post('/account/recovery-codes', () => problem(401, 'Sign-in failed', 'sign_in_failed'))
    await show()
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    await enterCode(user, 'Current code from the app', '000000', 'Generate codes')
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe('/konto/sicherheit')
  })

  test('change password: success clears the fields and names the ended sessions', async () => {
    const user = userEvent.setup()
    post('/account/password', () => new HttpResponse(null, { status: 204 }))
    await show()
    await user.type(screen.getByLabelText('Current password'), 'alt-passwort')
    await user.type(screen.getByLabelText('New password'), 'neues-passwort-123')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(sentTo('/account/password')[0]?.body).toEqual({ current_password: 'alt-passwort', new_password: 'neues-passwort-123' })
    expect(screen.getByLabelText('Current password')).toHaveValue('')
    expect(screen.getByLabelText('New password')).toHaveValue('')
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password')
    expect(screen.getByLabelText('Current password')).toHaveAttribute('autocomplete', 'current-password')
  })

  test('a wrong current password and a too-short new one show the error text, no sign-out', async () => {
    const user = userEvent.setup()
    let response = () => problem(401, 'Sign-in failed', 'sign_in_failed')
    post('/account/password', () => response())
    await show()
    await user.type(screen.getByLabelText('Current password'), 'falsch')
    await user.type(screen.getByLabelText('New password'), 'neues-passwort-123')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe('/konto/sicherheit')
    expect(screen.getByLabelText('New password')).toHaveValue('neues-passwort-123')

    response = () => problem(422, 'Das Passwort muss mindestens 12 Zeichen lang sein')
    await user.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText('Das Passwort muss mindestens 12 Zeichen lang sein')).toBeInTheDocument()
    expect(location()).toBe('/konto/sicherheit')
  })

  test('an OIDC account sees no password section', async () => {
    await show({ ...sessionAdmin, user: { ...sessionAdmin.user, kind: 'oidc', totp_enabled: false } })
    expect(screen.getByText('Sign-in through your provider; the provider manages password and second factor.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Change password' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change authenticator' })).not.toBeInTheDocument()
  })

  test('appearance only in the account: the Dark tile sets it, the sidebar has no choice', async () => {
    const user = userEvent.setup()
    await show(sessionAdmin, '/konto/einstellungen')
    const account = screen.getByRole('group', { name: 'Appearance' })
    expect(within(account).getByRole('radio', { name: 'Auto' })).toBeChecked()
    const sent: unknown[] = []
    server.use(http.put(`${BASE}/account/appearance`, async ({ request }) => {
      sent.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }))
    await user.click(within(account).getByRole('radio', { name: 'Dark' }))
    expect(within(account).getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(await screen.findByText('Saved.')).toHaveAttribute('role', 'status')
    expect(sent).toEqual([{ appearance: 'dark' }])
    expect(screen.getAllByRole('group', { name: 'Appearance' })).toHaveLength(1)
  })

  test('appearance: an error on save reverts the choice', async () => {
    const user = userEvent.setup()
    await show(sessionAdmin, '/konto/einstellungen')
    server.use(http.put(`${BASE}/account/appearance`, () => problem(500, 'Saving failed')))
    await user.click(screen.getByRole('radio', { name: 'Light' }))
    expect(await screen.findByText('Saving failed')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  test('appearance from the account applies on this device after sign-in', async () => {
    await show({ ...sessionAdmin, user: { ...sessionAdmin.user, appearance: 'dark' } }, '/konto/einstellungen')
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('focus does not move to the H1 on a tab change', async () => {
    const user = userEvent.setup()
    await show(sessionAdmin, '/konto')
    await user.click(screen.getByRole('link', { name: 'Security' }))
    expect(location()).toBe('/konto/sicherheit')
    expect(screen.getByRole('link', { name: 'Security' })).toHaveFocus()
  })

  test('account without axe violations', async () => {
    const user = userEvent.setup()
    const { container } = await show()
    expect(await axe(container)).toHaveNoViolations()
    for (const path of ['/konto', '/konto/einstellungen']) {
      const r = await show(sessionAdmin, path)
      expect(await axe(r.container)).toHaveNoViolations()
      r.unmount()
    }
    await user.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    expect(await axe(container)).toHaveNoViolations()
  })

  test('the account is reachable for viewers', async () => {
    await show({ ...sessionAdmin, user: { ...sessionAdmin.user, role: 'viewer' } })
    expect(within(twoFactor()).getByText('Set up')).toBeInTheDocument()
  })
})
