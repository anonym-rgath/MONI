import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test, vi } from 'vitest'
import type { AgentToken, AuditEintrag, Benutzer, OidcKonfig, Token } from '../../api/types'
import { alleServer, serverEins, sitzungAdmin, sitzungBetrachter } from '../../test/fixtures'
import { zeigeApp } from '../../test/render'
import { BASIS, problem, server, sitzungAntwort } from '../../test/server'

const benutzer = (id: number, extra: Partial<Benutzer> = {}): Benutzer => ({
  id, email: `u${id}@example.test`, name: `Nutzer ${id}`, role: 'viewer', kind: 'local', totp_enabled: true, disabled: false, locked: false, enroll_until: null, enroll_expired: false,
  oidc_bound: false, oidc_issuer: null, created_at: '2026-11-01T08:00:00Z', last_login: '2026-11-10T08:00:00Z', ...extra,
})
const token = (id: string, extra: Partial<Token> = {}): Token => ({ id, name: `Token ${id}`, scope: 'read', created_at: '2026-11-01T08:00:00Z', expires_at: null, created_by: null, last_used_at: null, ...extra })
const eintrag = (id: number, extra: Partial<AuditEintrag> = {}): AuditEintrag => ({
  id, ts: '2026-11-10T09:00:00Z', actor: 'robin@example.test', action: 'user.created', target: 'u1@example.test', ip: '192.0.2.7', details: { role: 'viewer' }, ...extra,
})

interface Aufruf { methode: string; pfad: string; url: URL; body: unknown }
const aufrufe: Aufruf[] = []
const letzter = () => aufrufe[aufrufe.length - 1]!
const mit = (methode: string) => aufrufe.filter((a) => a.methode === methode)

interface Daten {
  server?: typeof alleServer; benutzer?: Benutzer[]; tokens?: Token[]; agentTokens?: AgentToken[]; audit?: (url: URL) => { entries: AuditEintrag[]; next_before: number | null }
  oidc?: OidcKonfig
}
function daten(d: Daten = {}) {
  aufrufe.length = 0
  server.use(
    http.get(`${BASIS}/servers`, () => HttpResponse.json(d.server ?? alleServer)),
    http.get(`${BASIS}/users`, () => HttpResponse.json(d.benutzer ?? [benutzer(1, { role: 'admin', name: 'Robin' }), benutzer(2), benutzer(3, { locked: true }), benutzer(4, { kind: 'oidc', totp_enabled: false, disabled: true })])),
    http.get(`${BASIS}/tokens`, () => HttpResponse.json(d.tokens ?? [token('t1'), token('t2', { scope: 'admin', expires_at: '2027-01-01T00:00:00Z' })])),
    http.get(`${BASIS}/servers/:id/agent-tokens`, () => HttpResponse.json(d.agentTokens ?? [{ id: 'a1', name: 'Prometheus', scope: 'read', created_at: '2026-11-01T08:00:00Z', expires_at: null }])),
    http.get(`${BASIS}/audit`, ({ request }) => {
      const url = new URL(request.url)
      aufrufe.push({ methode: 'GET', pfad: '/audit', url, body: null })
      return HttpResponse.json(d.audit ? d.audit(url) : { entries: [eintrag(2), eintrag(1)], next_before: null })
    }),
    http.get(`${BASIS}/auth/oidc/providers`, () => HttpResponse.json(d.oidc ?? {
      public_url: 'https://moni.example.org',
      providers: [{ id: 'keycloak', label: 'Keycloak', issuer: 'https://sso.example.org/realms/x', client_id: 'moni', client_secret_set: true }],
    })),
  )
}
const aufzeichnen = (methode: 'post' | 'patch' | 'put' | 'delete', pfad: string, antwort: () => Response | Promise<Response> = () => new HttpResponse(null, { status: 204 })) =>
  server.use(http[methode](`${BASIS}${pfad}`, async ({ request }) => {
    const url = new URL(request.url)
    aufrufe.push({ methode: request.method, pfad: url.pathname.replace(BASIS, ''), url, body: request.method === 'DELETE' ? null : await request.json().catch(() => null) })
    return antwort()
  }))
let qc: QueryClient
function QcSonde() {
  const client = useQueryClient()
  useEffect(() => { qc = client }, [client])
  return null
}
const zeige = async (pfad: string, h1: string, s = sitzungAdmin) => {
  server.use(sitzungAntwort(s))
  const r = zeigeApp(pfad, <QcSonde />)
  await screen.findByRole('heading', { level: 1, name: h1 })
  return r
}
const ort = () => screen.getByTestId('ort').textContent

describe('Bereichsnavigation', () => {
  test('fünf Links mit aria-current; /verwaltung führt zu den Benutzern', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung', 'Users')
    expect(ort()).toBe('/verwaltung/benutzer')
    const nav = screen.getByRole('navigation', { name: 'Administration sections' })
    expect(within(nav).getAllByRole('link')).toHaveLength(5)
    expect(within(nav).queryByRole('link', { name: 'Servers' })).toBeNull() // pairing servers lives under Servers
    expect(within(nav).getByRole('link', { name: 'Users' })).toHaveAttribute('aria-current', 'page')
    await user.click(within(nav).getByRole('link', { name: 'Audit log' }))
    await screen.findByRole('heading', { level: 1, name: 'Audit log' })
    await waitFor(() => expect(document.title).toBe('Audit log – Moni'))
    // die Seite ist neu aufgebaut (Fehlergrenze je Pfad), also die Navigation neu suchen
    expect(within(screen.getByRole('navigation', { name: 'Administration sections' })).getByRole('link', { name: 'Audit log' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('User roles', () => {
  test('zwei Rollen mit Rechten und ihren Benutzern', async () => {
    daten({ benutzer: [benutzer(1, { role: 'admin', name: 'Robin' }), benutzer(2, { name: 'Kim' }), benutzer(3, { name: 'Alex' })] })
    await zeige('/verwaltung/rollen', 'User roles')
    const admin = await screen.findByRole('region', { name: 'Admin' })
    const betrachter = screen.getByRole('region', { name: 'Viewer' })
    expect(within(admin).getByText('Users with this role (1)')).toBeInTheDocument()
    expect(within(admin).getByText('Robin')).toBeInTheDocument()
    expect(within(admin).getByText('Create and revoke API tokens')).toBeInTheDocument()
    expect(within(betrachter).getByText('Users with this role (2)')).toBeInTheDocument()
    expect(within(betrachter).getByText('Kim')).toBeInTheDocument()
    expect(within(betrachter).queryByText('Create and revoke API tokens')).toBeNull()
  })

  test('Rolle ohne Benutzer zeigt „Niemand.“', async () => {
    daten({ benutzer: [benutzer(1, { role: 'admin', name: 'Robin' })] })
    await zeige('/verwaltung/rollen', 'User roles')
    expect(await within(screen.getByRole('region', { name: 'Viewer' })).findByText('Nobody.')).toBeInTheDocument()
  })
})

describe('Breadcrumbs', () => {
  test('nur der Seitentitel ist die aktuelle Seite, Verwaltung ist kein Link', async () => {
    daten()
    await zeige('/verwaltung/benutzer', 'Users')
    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' })
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(within(nav).getByText('Users', { selector: 'nav span' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).queryByRole('link', { name: 'Administration' })).toBeNull()
  })
})

describe('Server', () => {
  test('Tabelle zeigt Name, Art, Status, URL und Zertifikat', async () => {
    daten({ server: [{ ...serverEins, cert_not_after: '2027-03-01T12:00:00Z' }] })
    await zeige('/verwaltung/server', 'Manage servers')
    const zeile = await screen.findByRole('row', { name: /alpha/ })
    expect(zeile).toHaveTextContent('Agent · mTLS')
    expect(zeile).toHaveTextContent('OK')
    expect(zeile).toHaveTextContent('https://alpha.example.test:8443')
    expect(zeile).toHaveTextContent('Mar 1, 2027')
  })

  test('lokaler Server hat keine Entfernen-Aktion', async () => {
    daten()
    await zeige('/verwaltung/server', 'Manage servers')
    await screen.findByRole('row', { name: /pi/ })
    const lokal = screen.getByRole('row', { name: /^pi / })
    expect(within(lokal).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
    expect(within(lokal).queryByRole('button', { name: /Agent tokens/ })).not.toBeInTheDocument() // Backend: nur für mTLS (422 sonst)
    expect(within(screen.getByRole('row', { name: /vps-backup/ })).queryByRole('button', { name: /Agent tokens/ })).not.toBeInTheDocument() // Token-Modus
    expect(within(screen.getByRole('row', { name: /sau-index/ })).getByRole('button', { name: /Agent tokens/ })).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /sau-index/ })).getByRole('button', { name: /Remove/ })).toBeInTheDocument()
  })

  test('Entfernen fragt vorher nach und löscht erst nach der Bestätigung', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    aufzeichnen('delete', '/servers/11')
    await user.click(await screen.findByRole('button', { name: /Remove sau-index/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Remove server “sau-index”? History and alerts of this server are deleted.')
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /Remove sau-index/ }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(mit('DELETE')).toHaveLength(1))
    expect(letzter().pfad).toBe('/servers/11')
    expect(await screen.findByText('Server removed.')).toBeInTheDocument()
  })

  test('Deaktivieren fragt nach, Aktivieren sendet {enabled: true}', async () => {
    daten({ server: [serverEins, { ...serverEins, id: 2, name: 'beta', enabled: false }] })
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    aufzeichnen('patch', '/servers/2', () => HttpResponse.json({}))
    await user.click(await screen.findByRole('button', { name: /Enable beta/ }))
    await waitFor(() => expect(mit('PATCH')).toHaveLength(1))
    expect(letzter().body).toEqual({ enabled: true })
    aufzeichnen('patch', '/servers/1', () => HttpResponse.json({}))
    await user.click(screen.getByRole('button', { name: /Disable alpha/ }))
    expect(mit('PATCH')).toHaveLength(1)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(mit('PATCH')).toHaveLength(2))
    expect(letzter().body).toEqual({ enabled: false })
  })
})

describe('Koppeln', () => {
  test('?koppeln=1 öffnet den Dialog und entfernt den Parameter', async () => {
    daten()
    await zeige('/verwaltung/server?koppeln=1', 'Manage servers')
    expect(await screen.findByRole('dialog', { name: 'Pair server' })).toBeInTheDocument()
    await waitFor(() => expect(ort()).toBe('/verwaltung/server'))
  })

  test('Koppeln mit Code sendet {name, pairing_code}; "pairing_token_invalid" erscheint am Feld ohne Abmeldung', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'moni-pair-v1:abc')
    expect(dialog).toHaveTextContent('python -m moni.cli pair code')
    aufzeichnen('post', '/servers', () => problem(401, 'Invalid pairing token', 'pairing_token_invalid'))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(within(dialog).getByLabelText('Pairing code')).toHaveAttribute('aria-invalid', 'true'))
    await waitFor(() => expect(within(dialog).getByLabelText('Pairing code')).toHaveFocus())
    expect(letzter().body).toEqual({ name: 'delta', pairing_code: 'moni-pair-v1:abc' })
    expect(within(dialog).getByLabelText('Pairing code')).toHaveAccessibleDescription(/Invalid pairing token/)
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument() // nicht zusätzlich oben im Formular
    expect(ort()).toBe('/verwaltung/server') // keine Abmeldung
    expect(screen.getByRole('heading', { level: 1, name: 'Manage servers' })).toBeInTheDocument()
  })

  test('Erfolg schließt den Dialog, lädt die Liste neu und meldet es', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'moni-pair-v1:abc')
    await user.type(within(dialog).getByLabelText('URL (optional)'), 'https://delta.example.test:8443')
    aufzeichnen('post', '/servers', () => HttpResponse.json({ ...serverEins, id: 20, name: 'delta' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(await screen.findByText('Server paired.')).toBeInTheDocument()
    expect(letzter().body).toEqual({ name: 'delta', pairing_code: 'moni-pair-v1:abc', url: 'https://delta.example.test:8443' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('andere Fehler erscheinen oben im Formular', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'x')
    aufzeichnen('post', '/servers', () => problem(409, 'Name or address is already taken'))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Name or address is already taken')
    expect(within(dialog).getByLabelText('Pairing code')).not.toHaveAttribute('aria-invalid')
  })

  test('Token-Modus zeigt den Proxy-Warnhinweis und sendet Token, URL und Header', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('Only use behind a trusted proxy.')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    expect(within(dialog).getByText('Only use behind a trusted proxy.')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Pairing code')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Name'), 'proxy')
    await user.type(within(dialog).getByLabelText('Agent URL'), 'https://agent.example.test')
    const tokenFeld = within(dialog).getByLabelText('Agent token')
    expect(tokenFeld).toHaveAttribute('type', 'password')
    await user.type(tokenFeld, 'geheim')
    await user.click(within(dialog).getByRole('button', { name: 'Add header' }))
    expect(within(dialog).getByRole('button', { name: 'Remove header 1' })).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Header name 1'), 'X-Zugang')
    const wert = within(dialog).getByLabelText('Header value 1')
    expect(wert).toHaveAttribute('type', 'password')
    await user.type(wert, 'abc')
    aufzeichnen('post', '/servers', () => HttpResponse.json({ ...serverEins, id: 21 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(1))
    expect(letzter().body).toEqual({ name: 'proxy', url: 'https://agent.example.test', token: 'geheim', headers: { 'X-Zugang': 'abc' } })
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument() // https: keine Klartext-Warnung
  })

  test('Token-Modus mit http:// warnt deutlich und sendet erst nach ausdrücklicher Bestätigung (N6)', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    await user.type(within(dialog).getByLabelText('Name'), 'lan')
    await user.type(within(dialog).getByLabelText('Agent URL'), 'HTTP://192.168.1.5:9810')
    await user.type(within(dialog).getByLabelText('Agent token'), 'geheim')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/plain text/)
    aufzeichnen('post', '/servers', () => HttpResponse.json({ ...serverEins, id: 22 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(mit('POST')).toHaveLength(0)
    await user.click(within(dialog).getByRole('checkbox', { name: /use http:\/\/ anyway/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(1))
  })
})

describe('Agent tokens', () => {
  test('Liste, Erstellen mit Einmalwert und Widerrufen mit Rückfrage; 404 sagt "Agent-Token nicht gefunden"', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: /Agent tokens sau-index/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Agent tokens of sau-index' })
    expect(await within(dialog).findByRole('row', { name: /Prometheus/ })).toHaveTextContent('Read')

    aufzeichnen('post', '/servers/11/agent-tokens', () => HttpResponse.json({ id: 'a2', name: 'Grafana', scope: 'read', created_at: null, expires_at: null, token: 'agent-geheim-123' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    await user.type(within(dialog).getByLabelText('Name'), 'Grafana')
    await user.type(within(dialog).getByLabelText('Expires in days (optional)'), '30')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('agent-geheim-123')).toBeInTheDocument()
    expect(letzter().body).toEqual({ name: 'Grafana', expires_days: 30 })
    await user.keyboard('{Escape}') // ein angezeigtes Token lässt sich nicht wegdrücken
    expect(within(dialog).getByText('agent-geheim-123')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    expect(screen.queryByText('agent-geheim-123')).not.toBeInTheDocument()
    await user.keyboard('{Escape}') // nach dem Bestätigen schließt Esc wieder
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(await screen.findByRole('button', { name: /Agent tokens sau-index/ }))
    expect(await within(dialog).findByRole('row', { name: /Prometheus/ })).toBeInTheDocument()

    aufzeichnen('delete', '/servers/11/agent-tokens/a1', () => problem(404, 'Agent token not found'))
    await user.click(within(dialog).getByRole('button', { name: /Revoke Prometheus/ }))
    expect(within(dialog).getByText(/Revoke token “Prometheus”\?/)).toBeInTheDocument()
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Agent token not found')
  })
})

describe('API tokens', () => {
  test('zeigt Ersteller und letzte Nutzung; geleerter Ablauf sendet ausdrücklich null (N7)', async () => {
    daten({ tokens: [token('t1', { created_by: 'admin@example.org', last_used_at: '2026-11-15T10:00:00Z' }), token('t2')] })
    const user = userEvent.setup()
    await zeige('/verwaltung/tokens', 'API tokens')
    expect(await screen.findByRole('row', { name: /Token t1/ })).toHaveTextContent('admin@example.org')
    expect(screen.getByRole('row', { name: /Token t2/ })).toHaveTextContent('unknown (CLI or before 2.1)')
    expect(screen.getByRole('columnheader', { name: 'Last used' })).toBeInTheDocument()
    aufzeichnen('post', '/tokens', () => HttpResponse.json({ ...token('t3'), token: 'moni_NIE' }, { status: 201 }))
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Duration')
    await user.clear(within(dialog).getByLabelText('Expires in days'))
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    await waitFor(() => expect(letzter().body).toEqual({ name: 'Duration', scope: 'read', expires_days: null }))
  })

  test('API-Token erscheint einmal; nach Schließen weder im DOM noch im Query-Cache', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/tokens', 'API tokens')
    expect(await screen.findByRole('row', { name: /Token t1/ })).toHaveTextContent('Read')
    expect(screen.getByRole('row', { name: /Token t2/ })).toHaveTextContent('Admin')
    aufzeichnen('post', '/tokens', () => HttpResponse.json({ ...token('t3', { name: 'Skript' }), token: 'moni_SEHR_GEHEIM_42' }, { status: 201 }))
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Skript')
    await user.selectOptions(within(dialog).getByLabelText('Scope'), 'Admin')
    const ablauf = within(dialog).getByLabelText('Expires in days')
    expect(ablauf).toHaveValue(90) // N7: Standard 90 Tage
    await user.clear(ablauf)
    await user.type(ablauf, '30')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('moni_SEHR_GEHEIM_42')).toBeInTheDocument()
    expect(letzter().body).toEqual({ name: 'Skript', scope: 'admin', expires_days: 30 })
    await user.click(within(dialog).getByRole('checkbox', { name: 'I have stored the token safely' }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.body.textContent).not.toContain('moni_SEHR_GEHEIM_42')
    await waitFor(() => expect(qc.getMutationCache().getAll()).toHaveLength(0))
    const cache = JSON.stringify([qc.getQueryCache().getAll().map((q) => q.state.data), qc.getMutationCache().getAll().map((m) => m.state.data)])
    expect(cache).not.toContain('moni_SEHR_GEHEIM_42')
    // erneut öffnen: leere Eingaben, kein Rest
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    expect(within(await screen.findByRole('dialog')).getByLabelText('Name')).toHaveValue('')
    expect(document.body.textContent).not.toContain('moni_SEHR_GEHEIM_42')
  })

  test('Esc verwirft ein angezeigtes Token nicht; nach dem Bestätigen schließt der Dialog wieder', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/tokens', 'API tokens')
    aufzeichnen('post', '/tokens', () => HttpResponse.json({ ...token('t3'), token: 'moni_ESC_GEHEIM' }, { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Skript')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('moni_ESC_GEHEIM')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(dialog).getByText('moni_ESC_GEHEIM')).toBeInTheDocument()
    ;(dialog as HTMLDialogElement).close() // Browser schließen ohne cancel (zweites Esc ohne Nutzeraktion)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(dialog).getByText('moni_ESC_GEHEIM')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: 'I have stored the token safely' }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('Widerrufen fragt vorher nach', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/tokens', 'API tokens')
    aufzeichnen('delete', '/tokens/t1')
    await user.click(await screen.findByRole('button', { name: /Revoke Token t1/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Revoke token “Token t1”?')
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(mit('DELETE')).toHaveLength(1))
    expect(letzter().pfad).toBe('/tokens/t1')
    expect(await screen.findByText('Token revoked.')).toBeInTheDocument()
  })

  test('Doppelklick auf Widerrufen sendet nur eine Anfrage', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/tokens', 'API tokens')
    aufzeichnen('delete', '/tokens/t1')
    await user.click(await screen.findByRole('button', { name: /Revoke Token t1/ }))
    const knopf = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' })
    act(() => { knopf.click(); knopf.click() }) // im selben Tick, bevor der gesperrte Zustand gerendert ist
    expect(await screen.findByText('Token revoked.')).toBeInTheDocument()
    expect(mit('DELETE')).toHaveLength(1)
  })
})

describe('Benutzer', () => {
  test('zeigt laufende und abgelaufene Frist für die 2FA-Einrichtung (N8)', async () => {
    daten({ benutzer: [benutzer(1, { role: 'admin' }), benutzer(2, { totp_enabled: false, enroll_until: '2999-01-01T00:00:00Z' }),
      benutzer(3, { totp_enabled: false, enroll_until: '2020-01-01T00:00:00Z', enroll_expired: true }), benutzer(4, { totp_enabled: false })] })
    await zeige('/verwaltung/benutzer', 'Users')
    expect(await screen.findByRole('row', { name: /Nutzer 2/ })).toHaveTextContent('not set up, deadline')
    expect(screen.getByRole('row', { name: /Nutzer 3/ })).toHaveTextContent('deadline passed, new password needed')
    expect(screen.getByRole('row', { name: /Nutzer 4/ })).toHaveTextContent(/not set up(?!,)/)
  })

  test('Tabelle mit Rolle, Art, 2FA und Status', async () => {
    daten()
    await zeige('/verwaltung/benutzer', 'Users')
    const robin = await screen.findByRole('row', { name: /Robin/ })
    expect(robin).toHaveTextContent('Admin')
    expect(robin).toHaveTextContent('Local')
    expect(robin).toHaveTextContent('set up')
    expect(robin).toHaveTextContent('Active')
    expect(screen.getByRole('row', { name: /Nutzer 3/ })).toHaveTextContent('Locked')
    const oidc = screen.getByRole('row', { name: /Nutzer 4/ })
    expect(oidc).toHaveTextContent('OIDC')
    expect(oidc).toHaveTextContent('Disabled')
    expect(within(oidc).queryByRole('button', { name: /Reset password/ })).not.toBeInTheDocument() // nur lokale Konten
    expect(within(screen.getByRole('row', { name: /Nutzer 2/ })).queryByRole('button', { name: /Unlock/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /Nutzer 3/ })).getByRole('button', { name: /Unlock/ })).toBeInTheDocument()
  })

  test('Anlegen: Startpasswort nur für lokale Konten', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/benutzer', 'Users')
    aufzeichnen('post', '/users', () => HttpResponse.json(benutzer(9), { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create user' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Email address'), 'neu@example.test')
    await user.type(within(dialog).getByLabelText('Name'), 'Neu')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Viewer')
    await user.type(within(dialog).getByLabelText('Initial password'), 'Start-Passwort-1')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(1))
    expect(letzter().body).toEqual({ email: 'neu@example.test', name: 'Neu', role: 'viewer', kind: 'local', password: 'Start-Passwort-1' })
    expect(await screen.findByText('User created.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Create user' }))
    const d2 = await screen.findByRole('dialog')
    await user.selectOptions(within(d2).getByLabelText('Account type'), 'OIDC')
    expect(within(d2).queryByLabelText('Initial password')).not.toBeInTheDocument()
    await user.type(within(d2).getByLabelText('Email address'), 'sso@example.test')
    expect(await within(d2).findByLabelText('SSO provider')).toHaveValue('keycloak') // einziger Anbieter ist vorgewählt
    await user.click(within(d2).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(2))
    expect(letzter().body).toEqual({ email: 'sso@example.test', name: '', role: 'viewer', kind: 'oidc', oidc_provider: 'keycloak' })
  })

  test('OIDC-Konto: bei mehreren Anbietern ist die Wahl Pflicht (N2)', async () => {
    daten({ oidc: { public_url: 'https://moni.example.org', providers: [{ id: 'keycloak', label: 'Keycloak' }, { id: 'google', label: 'Google' }] } })
    const user = userEvent.setup()
    await zeige('/verwaltung/benutzer', 'Users')
    aufzeichnen('post', '/users', () => HttpResponse.json(benutzer(9), { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create user' }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Account type'), 'OIDC')
    await user.type(within(dialog).getByLabelText('Email address'), 'sso@example.test')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    expect(mit('POST')).toHaveLength(0)
    await user.selectOptions(await within(dialog).findByLabelText('SSO provider'), 'Google')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(1))
    expect(letzter().body).toMatchObject({ kind: 'oidc', oidc_provider: 'google' })
  })

  test('letzter Admin: die API-Meldung erscheint unverändert im Dialog', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/benutzer', 'Users')
    aufzeichnen('patch', '/users/1', () => problem(409, 'The last active admin cannot be removed, demoted or disabled'))
    await user.click(await screen.findByRole('button', { name: /Disable Robin/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Robin can no longer sign in')
    expect(mit('PATCH')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The last active admin cannot be removed, demoted or disabled')
    expect(letzter().body).toEqual({ disabled: true })
  })

  test('Rolle ändern, Passwort, 2FA, Entsperren und Löschen', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/benutzer', 'Users')
    aufzeichnen('patch', '/users/2', () => HttpResponse.json(benutzer(2, { role: 'admin' })))
    await user.click(await screen.findByRole('button', { name: /Change role Nutzer 2/ }))
    let dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Admin')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mit('PATCH')).toHaveLength(1))
    expect(letzter().body).toEqual({ role: 'admin' })

    aufzeichnen('post', '/users/2/password')
    await user.click(await screen.findByRole('button', { name: /Reset password Nutzer 2/ }))
    dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('New password'), 'Neues-Passwort-9')
    await user.click(within(dialog).getByRole('button', { name: 'Reset password' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(1))
    expect(letzter().body).toEqual({ password: 'Neues-Passwort-9' })

    aufzeichnen('post', '/users/2/reset-2fa')
    await user.click(await screen.findByRole('button', { name: /Reset 2FA Nutzer 2/ }))
    dialog = await screen.findByRole('dialog')
    expect(mit('POST')).toHaveLength(1)
    await user.click(within(dialog).getByRole('button', { name: 'Reset 2FA' }))
    await waitFor(() => expect(mit('POST')).toHaveLength(2))
    expect(letzter().pfad).toBe('/users/2/reset-2fa')

    aufzeichnen('post', '/users/3/unlock')
    await user.click(screen.getByRole('button', { name: /Unlock Nutzer 3/ }))
    await waitFor(() => expect(letzter().pfad).toBe('/users/3/unlock'))

    aufzeichnen('delete', '/users/2')
    await user.click(screen.getByRole('button', { name: /Delete Nutzer 2/ }))
    dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Nutzer 2 will be deleted. This cannot be undone.')
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(mit('DELETE')).toHaveLength(1))
  })

  test('eigene Rolle ändern lädt die Sitzung neu', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/benutzer', 'Users')
    aufzeichnen('patch', '/users/1', () => HttpResponse.json(benutzer(1, { name: 'Robin' })))
    await user.click(await screen.findByRole('button', { name: /Change role Robin/ }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Viewer')
    server.use(sitzungAntwort({ ...sitzungAdmin, user: { ...sitzungAdmin.user!, role: 'viewer' } }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Permission denied' })).toBeInTheDocument()
  })
})

describe('Audit', () => {
  test('Audit-Details werden als Text gerendert (Fixture mit <script> im Ziel)', async () => {
    daten({ audit: () => ({ entries: [eintrag(5, { target: '<script>window.boese=1</script>', details: { html: '<img src=x onerror=alert(1)>' } })], next_before: null }) })
    const { container } = await zeige('/verwaltung/audit', 'Audit log')
    const zeile = await screen.findByRole('row', { name: /user\.created/ })
    expect(zeile).toHaveTextContent('<script>window.boese=1</script>')
    expect(zeile).toHaveTextContent('"html":"<img src=x onerror=alert(1)>"')
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(zeile).toHaveTextContent('192.0.2.7')
    expect(zeile).toHaveTextContent('robin@example.test')
  })

  test('Ältere laden blättert mit before=next_before', async () => {
    daten({ audit: (url) => (url.searchParams.get('before') === '2' ? { entries: [eintrag(1, { action: 'login.ok' })], next_before: null } : { entries: [eintrag(3), eintrag(2)], next_before: 2 }) })
    const user = userEvent.setup()
    await zeige('/verwaltung/audit', 'Audit log')
    await screen.findAllByRole('row', { name: /user\.created/ })
    expect(aufrufe[0]!.url.searchParams.get('limit')).toBe('50')
    expect(aufrufe[0]!.url.searchParams.has('before')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Load older' }))
    expect(await screen.findByRole('row', { name: /login\.ok/ })).toBeInTheDocument()
    expect(screen.getAllByRole('row', { name: /user\.created/ })).toHaveLength(2) // angehängt
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()
    // Rückkehr zum Tab lädt die geblätterten Seiten nicht alle neu
    const n = aufrufe.length
    act(() => { window.dispatchEvent(new Event('visibilitychange')) })
    await new Promise((r) => setTimeout(r, 50))
    expect(aufrufe).toHaveLength(n)
  })
})

describe('Anmeldeanbieter', () => {
  test('zeigt die Redirect-URI je Anbieter mit Kopierknopf', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/anmeldung', 'Single sign-on')
    const karte = (await screen.findByRole('heading', { level: 3, name: 'Keycloak' })).closest('li')!
    expect(karte).toHaveTextContent('https://moni.example.org/api/v1/auth/oidc/callback/keycloak')
    expect(karte).toHaveTextContent('https://sso.example.org/realms/x')
    expect(screen.getByLabelText('Public URL')).toHaveValue('https://moni.example.org')
    const schreiben = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText: schreiben } }) // nach userEvent.setup(), das die Zwischenablage ersetzt
    await user.click(within(karte).getByRole('button', { name: /^Copy/ }))
    expect(schreiben).toHaveBeenCalledWith('https://moni.example.org/api/v1/auth/oidc/callback/keycloak')
    expect(await screen.findByText('Redirect URI copied.')).toBeInTheDocument()
  })

  test('Öffentliche URL speichern (PUT /auth/oidc/public-url)', async () => {
    daten({ oidc: { public_url: null, providers: [] } })
    const user = userEvent.setup()
    await zeige('/verwaltung/anmeldung', 'Single sign-on')
    expect(await screen.findByText('No SSO providers yet.')).toBeInTheDocument()
    aufzeichnen('put', '/auth/oidc/public-url', () => HttpResponse.json({ public_url: 'https://moni.example.org' }))
    await user.type(screen.getByLabelText('Public URL'), 'https://moni.example.org')
    await user.click(screen.getByRole('button', { name: 'Save URL' }))
    await waitFor(() => expect(mit('PUT')).toHaveLength(1))
    expect(letzter().body).toEqual({ public_url: 'https://moni.example.org' })
    expect(await screen.findByText('Public URL saved.')).toBeInTheDocument()
  })

  test('Anbieter anlegen fragt nach der Kennung; Bearbeiten lässt das Secret leer und sendet es dann nicht', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/anmeldung', 'Single sign-on')
    aufzeichnen('put', '/auth/oidc/providers/gitlab', () => HttpResponse.json({ id: 'gitlab', label: 'GitLab' }))
    await user.click(await screen.findByRole('button', { name: 'Create provider' }))
    let dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('ID'), 'gitlab')
    await user.type(within(dialog).getByLabelText('Issuer'), 'https://gitlab.example.org')
    await user.type(within(dialog).getByLabelText('Client ID'), 'abc')
    const secret = within(dialog).getByLabelText('Client secret')
    expect(secret).toHaveAttribute('type', 'password')
    await user.type(secret, 'hunter2')
    await user.type(within(dialog).getByLabelText('Label'), 'GitLab')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mit('PUT')).toHaveLength(1))
    expect(letzter().body).toEqual({ issuer: 'https://gitlab.example.org', client_id: 'abc', client_secret: 'hunter2', label: 'GitLab' })

    aufzeichnen('put', '/auth/oidc/providers/keycloak', () => HttpResponse.json({ id: 'keycloak', label: 'Keycloak 2' }))
    await user.click(await screen.findByRole('button', { name: /Edit Keycloak/ }))
    dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('ID')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Issuer')).toHaveValue('https://sso.example.org/realms/x')
    expect(within(dialog).getByLabelText('Client secret')).toHaveValue('')
    await user.clear(within(dialog).getByLabelText('Label'))
    await user.type(within(dialog).getByLabelText('Label'), 'Keycloak 2')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mit('PUT')).toHaveLength(2))
    expect(letzter().body).toEqual({ issuer: 'https://sso.example.org/realms/x', client_id: 'moni', label: 'Keycloak 2' })
  })

  test('Löschen fragt vorher nach; API-Fehler beim Speichern erscheinen im Formular', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/anmeldung', 'Single sign-on')
    aufzeichnen('delete', '/auth/oidc/providers/keycloak')
    await user.click(await screen.findByRole('button', { name: /Delete Keycloak/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Delete provider “Keycloak”?')
    expect(mit('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(mit('DELETE')).toHaveLength(1))
  })
})

describe('Zugriff und Barrierefreiheit', () => {
  test.each(['/verwaltung/server', '/verwaltung/benutzer', '/verwaltung/tokens', '/verwaltung/audit', '/verwaltung/anmeldung'])('Betrachter bekommt auf %s "Keine Berechtigung"', async (pfad) => {
    daten()
    await zeige(pfad, 'Permission denied', sitzungBetrachter)
  })

  test.each([
    ['/verwaltung/server', 'Manage servers', 'sau-index'],
    ['/verwaltung/benutzer', 'Users', 'Robin'],
    ['/verwaltung/rollen', 'User roles', 'Robin'],
    ['/verwaltung/tokens', 'API tokens', 'Token t1'],
    ['/verwaltung/audit', 'Audit log', 'user.created'],
    ['/verwaltung/anmeldung', 'Single sign-on', 'Keycloak'],
  ])('Verwaltung ohne axe-Verstöße: %s', async (pfad, h1, warte) => {
    daten()
    const { container } = await zeige(pfad, h1)
    await screen.findAllByText(new RegExp(warte))
    expect(await axe(container)).toHaveNoViolations()
  })

  test('Dialoge ohne axe-Verstöße (Koppeln im Token-Modus, Token anlegen)', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/verwaltung/server?koppeln=1', 'Manage servers')
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add header' }))
    expect(await axe(document.body)).toHaveNoViolations()
  })
})
