import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Session } from '../../api/typen'
import { sitzungAdmin } from '../../test/fixtures'
import { zeigeApp } from '../../test/render'
import { BASIS, problem, server, sitzungAntwort } from '../../test/server'

const SECRET = 'JBSWY3DPEHPK3PXP'
const URI = `otpauth://totp/Moni:robin@example.test?secret=${SECRET}&issuer=Moni`
const CODES = ['aaaa-1111', 'bbbb-2222', 'cccc-3333']
const NEU = ['neu1-1111', 'neu2-2222']

interface Aufruf { pfad: string; body: unknown }
const aufrufe: Aufruf[] = []
const an = (pfad: string) => aufrufe.filter((a) => a.pfad === pfad)
function post(pfad: string, antwort: (body: unknown) => Response) {
  server.use(http.post(`${BASIS}${pfad}`, async ({ request }) => {
    const body: unknown = await request.json().catch(() => null)
    aufrufe.push({ pfad, body })
    return antwort(body)
  }))
}
let qc: QueryClient
function QcSonde() {
  const client = useQueryClient()
  useEffect(() => { qc = client }, [client])
  return null
}
async function zeige(s: Session = sitzungAdmin, pfad = '/konto/sicherheit') {
  aufrufe.length = 0
  server.use(sitzungAntwort(s))
  const r = zeigeApp(pfad, <QcSonde />)
  await screen.findByRole('heading', { level: 1, name: 'Account' })
  return r
}
const ort = () => screen.getByTestId('ort').textContent
const zweiFaktor = () => screen.getByRole('region', { name: 'Two-factor authentication' })

async function codeEingeben(nutzer: ReturnType<typeof userEvent.setup>, label: RegExp | string, wert: string, knopf: string) {
  await nutzer.type(await screen.findByLabelText(label), wert)
  await nutzer.click(screen.getByRole('button', { name: knopf }))
}

describe('Account', () => {
  test('Reiter, Profil, Titel; Benutzerblock der Seitenleiste führt hierher', async () => {
    await zeige(sitzungAdmin, '/konto')
    expect(document.title).toBe('Account – Moni')
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
    const reiter = screen.getByRole('navigation', { name: 'Account sections' })
    expect(within(reiter).getByRole('link', { name: 'Personal details' })).toHaveAttribute('aria-current', 'page')
    expect(within(reiter).getByRole('link', { name: 'Security' })).toHaveAttribute('href', '/konto/sicherheit')
    expect(within(reiter).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/konto/einstellungen')
    const profil = screen.getByRole('region', { name: 'Profile' })
    expect(within(profil).getByText('Robin')).toBeInTheDocument()
    expect(within(profil).getByText('robin@example.test')).toBeInTheDocument()
    const zugang = screen.getByRole('region', { name: 'Access' })
    expect(within(zugang).getByText('Admin')).toBeInTheDocument()
    expect(within(zugang).getByText('Local account')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Robin · Admin' })).toHaveAttribute('href', '/konto')
  })

  test('Authenticator wechseln fragt zuerst den aktuellen Code', async () => {
    const nutzer = userEvent.setup()
    post('/auth/totp/setup', () => HttpResponse.json({ secret: SECRET, otpauth_uri: URI }))
    post('/auth/totp/confirm', () => HttpResponse.json({ recovery_codes: NEU }))
    await zeige()
    await nutzer.click(screen.getByRole('button', { name: 'Change authenticator' }))
    // Schritt 1: nur der aktuelle Code, noch kein Secret, kein Setup-Aufruf
    expect(await screen.findByLabelText('Current code from the app')).toBeInTheDocument()
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    expect(an('/auth/totp/setup')).toHaveLength(0)

    await nutzer.type(screen.getByLabelText('Current code from the app'), '123456')
    await nutzer.click(screen.getByRole('button', { name: 'Continue' }))
    // Schritt 2 und 3: QR, Secret, neuer Code
    expect(await screen.findByText(SECRET)).toBeInTheDocument()
    expect(an('/auth/totp/setup')[0]?.body).toEqual({ current_code: '123456' })
    expect(await screen.findByRole('img', { name: /QR code/ })).toBeInTheDocument()
    await nutzer.type(screen.getByLabelText('Code from the app'), '654321')
    await nutzer.click(screen.getByRole('button', { name: 'Confirm' }))
    // Schritt 4: neue Wiederherstellungscodes
    expect(await screen.findByText(NEU[0]!)).toBeInTheDocument()
    expect(an('/auth/totp/confirm')[0]?.body).toEqual({ code: '654321' })
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    await nutzer.click(screen.getByLabelText('I have stored the codes safely'))
    await nutzer.click(screen.getByRole('button', { name: 'Continue' }))
    // zurück in der Übersicht: nichts Einmaliges mehr im DOM oder Cache
    expect(await screen.findByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SECRET)
    expect(document.body.textContent).not.toContain(NEU[0])
    expect(document.querySelector('img[src^="data:"]')).toBeNull()
    expect(qc.getMutationCache().getAll()).toHaveLength(0)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(SECRET)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(NEU[0])
  })

  test('falscher aktueller Code beim Wechseln zeigt den Fehlertext und meldet nicht ab', async () => {
    const nutzer = userEvent.setup()
    post('/auth/totp/setup', () => problem(401, 'Sign-in failed', 'sign_in_failed'))
    await zeige()
    await nutzer.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await codeEingeben(nutzer, 'Current code from the app', '000000', 'Continue')
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(ort()).toBe('/konto/sicherheit')
    expect(screen.getByLabelText('Current code from the app')).toBeInTheDocument()
  })

  test('Abbrechen in jedem Schritt führt zur Übersicht und verwirft das Secret', async () => {
    const nutzer = userEvent.setup()
    post('/auth/totp/setup', () => HttpResponse.json({ secret: SECRET, otpauth_uri: URI }))
    await zeige()
    await nutzer.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await nutzer.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    await nutzer.click(screen.getByRole('button', { name: 'Change authenticator' }))
    await codeEingeben(nutzer, 'Current code from the app', '123456', 'Continue')
    await screen.findByText(SECRET)
    await nutzer.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Change authenticator' })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SECRET)
  })

  test('neue Wiederherstellungscodes warnen vor Ungültigkeit der alten und erscheinen einmal', async () => {
    const nutzer = userEvent.setup()
    post('/account/recovery-codes', () => HttpResponse.json({ recovery_codes: CODES }))
    await zeige()
    await nutzer.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    expect(screen.getByText('The old codes become invalid.')).toBeInTheDocument()
    expect(screen.queryByText(CODES[0]!)).not.toBeInTheDocument()
    await codeEingeben(nutzer, 'Current code from the app', '123456', 'Generate codes')
    for (const c of CODES) expect(await screen.findByText(c)).toBeInTheDocument()
    expect(an('/account/recovery-codes')[0]?.body).toEqual({ code: '123456' })
    await nutzer.click(screen.getByLabelText('I have stored the codes safely'))
    await nutzer.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('button', { name: 'Generate new recovery codes' })
    expect(document.body.textContent).not.toContain(CODES[0])
    expect(qc.getMutationCache().getAll()).toHaveLength(0)
    expect(JSON.stringify(qc.getQueryCache().getAll().map((q) => q.state.data))).not.toContain(CODES[0])
  })

  test('falscher Code bei den Wiederherstellungscodes bleibt angemeldet', async () => {
    const nutzer = userEvent.setup()
    post('/account/recovery-codes', () => problem(401, 'Sign-in failed', 'sign_in_failed'))
    await zeige()
    await nutzer.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    await codeEingeben(nutzer, 'Current code from the app', '000000', 'Generate codes')
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(ort()).toBe('/konto/sicherheit')
  })

  test('Passwort ändern: Erfolg leert die Felder und nennt die beendeten Sitzungen', async () => {
    const nutzer = userEvent.setup()
    post('/account/password', () => new HttpResponse(null, { status: 204 }))
    await zeige()
    await nutzer.type(screen.getByLabelText('Current password'), 'alt-passwort')
    await nutzer.type(screen.getByLabelText('New password'), 'neues-passwort-123')
    await nutzer.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText(/Password changed/)).toBeInTheDocument()
    expect(an('/account/password')[0]?.body).toEqual({ current_password: 'alt-passwort', new_password: 'neues-passwort-123' })
    expect(screen.getByLabelText('Current password')).toHaveValue('')
    expect(screen.getByLabelText('New password')).toHaveValue('')
    expect(screen.getByLabelText('New password')).toHaveAttribute('autocomplete', 'new-password')
    expect(screen.getByLabelText('Current password')).toHaveAttribute('autocomplete', 'current-password')
  })

  test('falsches aktuelles Passwort und zu kurzes neues zeigen den Fehlertext, keine Abmeldung', async () => {
    const nutzer = userEvent.setup()
    let antwort = () => problem(401, 'Sign-in failed', 'sign_in_failed')
    post('/account/password', () => antwort())
    await zeige()
    await nutzer.type(screen.getByLabelText('Current password'), 'falsch')
    await nutzer.type(screen.getByLabelText('New password'), 'neues-passwort-123')
    await nutzer.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(ort()).toBe('/konto/sicherheit')
    expect(screen.getByLabelText('New password')).toHaveValue('neues-passwort-123')

    antwort = () => problem(422, 'Das Passwort muss mindestens 12 Zeichen lang sein')
    await nutzer.click(screen.getByRole('button', { name: 'Change password' }))
    expect(await screen.findByText('Das Passwort muss mindestens 12 Zeichen lang sein')).toBeInTheDocument()
    expect(ort()).toBe('/konto/sicherheit')
  })

  test('OIDC-Konto sieht keinen Passwort-Abschnitt', async () => {
    await zeige({ ...sitzungAdmin, user: { ...sitzungAdmin.user, kind: 'oidc', totp_enabled: false } })
    expect(screen.getByText('Sign-in through your provider; the provider manages password and second factor.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Change password' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change authenticator' })).not.toBeInTheDocument()
  })

  test('Darstellung nur im Konto: Kachel Dunkel setzt sie, Seitenleiste hat keine Wahl', async () => {
    const nutzer = userEvent.setup()
    await zeige(sitzungAdmin, '/konto/einstellungen')
    const konto = screen.getByRole('group', { name: 'Appearance' })
    expect(within(konto).getByRole('radio', { name: 'Auto' })).toBeChecked()
    const gesendet: unknown[] = []
    server.use(http.put(`${BASIS}/account/appearance`, async ({ request }) => {
      gesendet.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }))
    await nutzer.click(within(konto).getByRole('radio', { name: 'Dark' }))
    expect(within(konto).getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(await screen.findByText('Saved.')).toHaveAttribute('role', 'status')
    expect(gesendet).toEqual([{ appearance: 'dark' }])
    expect(screen.getAllByRole('group', { name: 'Appearance' })).toHaveLength(1)
  })

  test('Darstellung: Fehler beim Speichern nimmt die Wahl zurück', async () => {
    const nutzer = userEvent.setup()
    await zeige(sitzungAdmin, '/konto/einstellungen')
    server.use(http.put(`${BASIS}/account/appearance`, () => problem(500, 'Speichern ging nicht')))
    await nutzer.click(screen.getByRole('radio', { name: 'Light' }))
    expect(await screen.findByText('Speichern ging nicht')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  test('Darstellung aus dem Konto gilt nach der Anmeldung auf diesem Gerät', async () => {
    await zeige({ ...sitzungAdmin, user: { ...sitzungAdmin.user, appearance: 'dark' } }, '/konto/einstellungen')
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('Fokus wandert beim Reiterwechsel nicht auf die H1', async () => {
    const nutzer = userEvent.setup()
    await zeige(sitzungAdmin, '/konto')
    await nutzer.click(screen.getByRole('link', { name: 'Security' }))
    expect(ort()).toBe('/konto/sicherheit')
    expect(screen.getByRole('link', { name: 'Security' })).toHaveFocus()
  })

  test('Konto ohne axe-Verstöße', async () => {
    const nutzer = userEvent.setup()
    const { container } = await zeige()
    expect(await axe(container)).toHaveNoViolations()
    for (const pfad of ['/konto', '/konto/einstellungen']) {
      const r = await zeige(sitzungAdmin, pfad)
      expect(await axe(r.container)).toHaveNoViolations()
      r.unmount()
    }
    await nutzer.click(screen.getByRole('button', { name: 'Generate new recovery codes' }))
    expect(await axe(container)).toHaveNoViolations()
  })

  test('Konto ist für Betrachter erreichbar', async () => {
    await zeige({ ...sitzungAdmin, user: { ...sitzungAdmin.user, role: 'viewer' } })
    expect(within(zweiFaktor()).getByText('Set up')).toBeInTheDocument()
  })
})
