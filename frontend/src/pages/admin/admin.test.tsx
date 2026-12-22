import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test, vi } from 'vitest'
import type { AgentToken, AuditEntry, Enrollment, Users, OidcConfig, Token } from '../../api/types'
import { allServers, serverOne, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { chooseAction, openActions } from '../../test/actions'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'

const users = (id: number, extra: Partial<Users> = {}): Users => ({
  id, email: `u${id}@example.test`, name: `Nutzer ${id}`, role: 'viewer', kind: 'local', totp_enabled: true, disabled: false, locked: false, enroll_until: null, enroll_expired: false,
  oidc_bound: false, oidc_issuer: null, created_at: '2026-11-01T08:00:00Z', last_login: '2026-11-10T08:00:00Z', ...extra,
})
const token = (id: string, extra: Partial<Token> = {}): Token => ({ id, name: `Token ${id}`, scope: 'read', created_at: '2026-11-01T08:00:00Z', expires_at: null, created_by: null, last_used_at: null, ...extra })
const entry = (id: number, extra: Partial<AuditEntry> = {}): AuditEntry => ({
  id, ts: '2026-11-10T09:00:00Z', actor: 'robin@example.test', action: 'user.created', target: 'u1@example.test', ip: '192.0.2.7', details: { role: 'viewer' }, ...extra,
})

interface Call { method: string; path: string; url: URL; body: unknown }
const calls: Call[] = []
const latest = () => calls[calls.length - 1]!
const byMethod = (method: string) => calls.filter((a) => a.method === method)

interface Data {
  server?: typeof allServers; users?: Users[]; tokens?: Token[]; agentTokens?: AgentToken[]; audit?: (url: URL) => { entries: AuditEntry[]; next_before: number | null }
  oidc?: OidcConfig; enrollments?: Enrollment[]
}
function data(d: Data = {}) {
  calls.length = 0
  server.use(
    http.get(`${BASE}/servers`, () => HttpResponse.json(d.server ?? allServers)),
    http.get(`${BASE}/users`, () => HttpResponse.json(d.users ?? [users(1, { role: 'admin', name: 'Robin' }), users(2), users(3, { locked: true }), users(4, { kind: 'oidc', totp_enabled: false, disabled: true })])),
    http.get(`${BASE}/two-factor-policy`, () => HttpResponse.json({ required: false })),
    http.get(`${BASE}/tokens`, () => HttpResponse.json(d.tokens ?? [token('t1'), token('t2', { scope: 'admin', expires_at: '2027-01-01T00:00:00Z' })])),
    http.get(`${BASE}/agent-enrollments`, () => HttpResponse.json(d.enrollments ?? [])),
    http.get(`${BASE}/servers/:id/agent-tokens`, () => HttpResponse.json(d.agentTokens ?? [{ id: 'a1', name: 'Prometheus', scope: 'read', created_at: '2026-11-01T08:00:00Z', expires_at: null }])),
    http.get(`${BASE}/audit`, ({ request }) => {
      const url = new URL(request.url)
      calls.push({ method: 'GET', path: '/audit', url, body: null })
      return HttpResponse.json(d.audit ? d.audit(url) : { entries: [entry(2), entry(1)], next_before: null })
    }),
    http.get(`${BASE}/auth/oidc/providers`, () => HttpResponse.json(d.oidc ?? {
      public_url: 'https://moni.example.org',
      providers: [{ id: 'keycloak', label: 'Keycloak', issuer: 'https://sso.example.org/realms/x', client_id: 'moni', client_secret_set: true }],
    })),
  )
}
const record = (method: 'post' | 'patch' | 'put' | 'delete', path: string, response: () => Response | Promise<Response> = () => new HttpResponse(null, { status: 204 })) =>
  server.use(http[method](`${BASE}${path}`, async ({ request }) => {
    const url = new URL(request.url)
    calls.push({ method: request.method, path: url.pathname.replace(BASE, ''), url, body: request.method === 'DELETE' ? null : await request.json().catch(() => null) })
    return response()
  }))
let qc: QueryClient
function QcProbe() {
  const client = useQueryClient()
  useEffect(() => { qc = client }, [client])
  return null
}
const show = async (path: string, h1: string, s = sessionAdmin) => {
  server.use(sessionResponse(s))
  const r = showApp(path, <QcProbe />)
  await screen.findByRole('heading', { level: 1, name: h1 })
  return r
}
const location = () => screen.getByTestId('location').textContent

describe('Section navigation', () => {
  test('seven links with aria-current; /admin leads to the users', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin', 'Users & access')
    expect(location()).toBe('/admin/users')
    const nav = screen.getByRole('navigation', { name: 'Administration sections' })
    expect(within(nav).getAllByRole('link').map((l) => l.textContent)).toEqual(['Servers', 'Users & access', 'API tokens', 'Status page', 'Audit log', 'Import & export', 'Help'])
    expect(within(nav).getByRole('link', { name: 'Users & access' })).toHaveAttribute('aria-current', 'page')
    await user.click(within(nav).getByRole('link', { name: 'Audit log' }))
    await screen.findByRole('heading', { level: 1, name: 'Audit log' })
    await waitFor(() => expect(document.title).toBe('Audit log – moni'))
    // the page is rebuilt (error boundary per path), so find the navigation again
    expect(within(screen.getByRole('navigation', { name: 'Administration sections' })).getByRole('link', { name: 'Audit log' })).toHaveAttribute('aria-current', 'page')
  })

  test('the servers page has its own entry and opens without the pairing dialog', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/audit', 'Audit log')
    await user.click(within(screen.getByRole('navigation', { name: 'Administration sections' })).getByRole('link', { name: 'Servers' }))
    await screen.findByRole('heading', { level: 1, name: 'Servers' })
    expect(await screen.findByRole('region', { name: 'Paired servers' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('Users & access: users and single sign-on are tabs, the entry stays current on both', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    for (const [tab, path] of [['Single sign-on', '/admin/sso'], ['Users', '/admin/users']] as const) {
      await user.click(within(screen.getByRole('navigation', { name: 'Users & access sections' })).getByRole('link', { name: tab }))
      await waitFor(() => expect(location()).toBe(path))
      expect(within(screen.getByRole('navigation', { name: 'Users & access sections' })).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page')
      expect(within(screen.getByRole('navigation', { name: 'Administration sections' })).getByRole('link', { name: 'Users & access' })).toHaveAttribute('aria-current', 'page')
      await waitFor(() => expect(document.title).toBe(`${tab} – moni`))
    }
  })
})

describe('Import & export', () => {
  test('a file is checked first and applied only on request', async () => {
    data()
    const user = userEvent.setup()
    const plan = (applied: boolean) => ({ applied, summary: { create: 1, update: 1, unchanged: 3, skip: 1, error: 0 }, entries: [
      { section: 'rules', name: 'Load', action: 'create' }, { section: 'checks', name: 'Site', action: 'update' },
      { section: 'channels', name: 'Hook', action: 'skip', reason: 'Needs its secret' }, { section: 'rules', name: 'CPU', action: 'unchanged' },
    ] })
    record('post', '/config/import', () => HttpResponse.json(plan(calls.filter((c) => c.path === '/config/import').length > 1)))
    const { container } = await show('/admin/import-export', 'Import & export')
    expect(screen.getByRole('link', { name: 'Download configuration' })).toHaveAttribute('href', '/api/v1/config/export')
    const file = new File([JSON.stringify({ format: 'moni-config', version: 1 })], 'c.json', { type: 'application/json' })
    await user.upload(screen.getByLabelText('Check a file for import'), file)
    expect(await screen.findByText('The import would add 1 and change 1 entries.')).toBeInTheDocument()
    const table = screen.getByRole('region', { name: 'Planned changes' })
    expect(within(table).getByRole('rowheader', { name: 'Hook' }).closest('tr')).toHaveTextContent('ChannelHookSkippedNeeds its secret')
    expect(within(table).queryByRole('rowheader', { name: 'CPU' })).toBeNull() // unchanged entries are not listed
    expect(calls[0]!.url.searchParams.get('dry_run')).toBeNull() // the server checks by default
    expect(calls[0]!.body).toEqual({ format: 'moni-config', version: 1 }) // the chosen file, not an empty value
    expect(await axe(container)).toHaveNoViolations()
    await user.click(screen.getByRole('button', { name: 'Apply import' }))
    expect(await screen.findByText('The configuration was imported.')).toBeInTheDocument()
    expect(calls[1]!.url.searchParams.get('dry_run')).toBe('false')
    expect(calls[1]!.body).toEqual({ format: 'moni-config', version: 1 })
    expect(screen.queryByRole('button', { name: 'Apply import' })).toBeNull()
  })

  test('a file that is not JSON is refused before upload', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/configuration', 'Import & export') // the old address leads here
    await user.upload(screen.getByLabelText('Check a file for import'), new File(['{'], 'c.json', { type: 'application/json' }))
    expect(await screen.findByText('The file is not valid JSON.')).toBeInTheDocument()
    expect(calls.filter((c) => c.path === '/config/import')).toHaveLength(0)
  })
})

describe('Roles', () => {
  test('the users page explains both roles; the old address leads there', async () => {
    data()
    await show('/admin/roles', 'Users & access')
    expect(location()).toBe('/admin/users')
    expect(within(screen.getByRole('region', { name: 'Admin' })).getByText('Create and revoke API tokens')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Viewer' })).queryByText('Create and revoke API tokens')).toBeNull()
  })
})

describe('Help', () => {
  test('shows the running version and links to the documentation of exactly that version', async () => {
    data()
    server.use(http.get(`${BASE}/info`, () => HttpResponse.json({ version: '9.8.7' })))
    await show('/admin/help', 'Help')
    expect(await screen.findByText('moni 9.8.7')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'What is new' })).toHaveAttribute('href', 'https://github.com/anonym-rgath/MONI/blob/v9.8.7/CHANGELOG.md')
    const docs = within(screen.getByRole('region', { name: 'Documentation' })).getAllByRole('link')
    expect(docs).toHaveLength(8)
    for (const d of docs) expect(d.getAttribute('href')).toMatch(/^https:\/\/github\.com\/anonym-rgath\/MONI\/blob\/v9\.8\.7\/docs\/[a-z]+\.md$/)
  })

  test('without an answer from the manager an error, but still the way to report a problem', async () => {
    data()
    server.use(http.get(`${BASE}/info`, () => HttpResponse.json({}, { status: 500 })))
    await show('/admin/help', 'Help')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Report a problem on GitHub' })).toBeInTheDocument()
  })
})

describe('Page header', () => {
  test.each([
    ['/admin/servers', 'Servers', 'Pair server'], ['/admin/users', 'Users & access', 'Create user'],
    ['/admin/sso', 'Users & access', 'Create provider'], ['/admin/tokens', 'API tokens', 'Create token'],
  ])('%s: a sentence and the primary button are in the header, without breadcrumbs', async (path, h1, button) => {
    data()
    await show(path, h1)
    const header = screen.getByRole('heading', { level: 1 }).closest('header')!
    expect(await within(header).findByRole('button', { name: button })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: button })).toHaveLength(1) // not once more in the content
    expect(header.querySelector('p')).not.toBeEmptyDOMElement()
    expect(screen.queryByRole('navigation', { name: 'Breadcrumbs' })).toBeNull()
  })
})

describe('Servers', () => {
  test('table shows name, kind, status, URL and certificate', async () => {
    data({ server: [{ ...serverOne, cert_not_after: '2027-03-01T12:00:00Z' }] })
    await show('/admin/servers', 'Servers')
    const row = await screen.findByRole('row', { name: /alpha/ })
    expect(row).toHaveTextContent('Agent · mTLS')
    expect(row).toHaveTextContent('OK')
    expect(row).toHaveTextContent('https://alpha.example.test:8443')
    expect(row).toHaveTextContent('Mar 1, 2027')
  })

  test('the local server has no remove action', async () => {
    data()
    await show('/admin/servers', 'Servers')
    await screen.findByRole('row', { name: /pi/ })
    const user = userEvent.setup()
    await openActions(user, 'pi')
    expect(screen.getByRole('button', { name: 'Disable pi' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Agent tokens/ })).not.toBeInTheDocument() // backend: only for mTLS (422 otherwise)
    await openActions(user, 'vps-backup')
    expect(screen.getByRole('button', { name: 'Remove vps-backup' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Agent tokens/ })).not.toBeInTheDocument() // Token mode
    await openActions(user, 'sau-index')
    expect(screen.getByRole('button', { name: 'Agent tokens sau-index' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove sau-index' })).toBeInTheDocument()
  })

  test('remove asks first and deletes only after confirmation', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    record('delete', '/servers/11')
    await chooseAction(user, 'Remove', 'sau-index')
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Remove server “sau-index”? History and alerts of this server are deleted.')
    expect(byMethod('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(byMethod('DELETE')).toHaveLength(0)
    await chooseAction(user, 'Remove', 'sau-index')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(byMethod('DELETE')).toHaveLength(1))
    expect(latest().path).toBe('/servers/11')
    expect(await screen.findByText('Server “sau-index” removed.')).toBeInTheDocument()
  })

  test('disable asks first, enable sends {enabled: true}', async () => {
    data({ server: [serverOne, { ...serverOne, id: 2, name: 'beta', enabled: false }] })
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    record('patch', '/servers/2', () => HttpResponse.json({}))
    await chooseAction(user, 'Enable', 'beta')
    await waitFor(() => expect(byMethod('PATCH')).toHaveLength(1))
    expect(latest().body).toEqual({ enabled: true })
    record('patch', '/servers/1', () => HttpResponse.json({}))
    await chooseAction(user, 'Disable', 'alpha')
    expect(byMethod('PATCH')).toHaveLength(1)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(byMethod('PATCH')).toHaveLength(2))
    expect(latest().body).toEqual({ enabled: false })
  })
})

const waitingWeb: Enrollment = { id: 7, name: 'web-1', url: 'https://web-1.example.test:9810', os: 'windows', created_by: 'user:robin@example.test', created_at: '2026-12-16T08:00:00Z', expires_at: '2026-12-17T08:00:00Z' }

describe('Agent installation', () => {
  test('creates the install script, downloads it and explains the next step', async () => {
    data()
    const created: Blob[] = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { created.push(b); return 'blob:x' }, revokeObjectURL: () => {} }))
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Install agent' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install agent' })
    await user.type(within(dialog).getByLabelText('Name'), 'web-1')
    await user.click(within(dialog).getByLabelText('Windows (service)'))
    await user.type(within(dialog).getByLabelText('Agent URL'), 'https://web-1.example.test:9810')
    expect(within(dialog).getByLabelText('Manager address')).toHaveValue(window.location.origin)
    await user.clear(within(dialog).getByLabelText('Manager address'))
    await user.type(within(dialog).getByLabelText('Manager address'), 'https://moni.example.test')
    record('post', '/agent-enrollments', () => HttpResponse.json({ ...waitingWeb, filename: 'install-moni-agent.ps1', script: '# script with token' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Create install script' }))
    expect(await within(dialog).findByRole('heading', { name: 'Install script for web-1' })).toHaveFocus()
    expect(latest().body).toEqual({ name: 'web-1', os: 'windows', url: 'https://web-1.example.test:9810', manager_url: 'https://moni.example.test' })
    expect(dialog).toHaveTextContent('powershell -ExecutionPolicy Bypass -File .\\install-moni-agent.ps1')
    expect(click).toHaveBeenCalledTimes(1)
    expect(await created[0]!.text()).toBe('# script with token')
    await user.click(within(dialog).getByRole('button', { name: 'Download again' }))
    expect(click).toHaveBeenCalledTimes(2)
    expect(await axe(dialog)).toHaveNoViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    click.mockRestore()
    vi.unstubAllGlobals()
  })

  test('errors stay in the form', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Install agent' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install agent' })
    await user.type(within(dialog).getByLabelText('Name'), 'web-1')
    await user.type(within(dialog).getByLabelText('Agent URL'), 'http://web-1')
    record('post', '/agent-enrollments', () => problem(422, 'mTLS requires an https:// URL', 'invalid_input'))
    await user.click(within(dialog).getByRole('button', { name: 'Create install script' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('mTLS requires an https:// URL')
    expect(latest().body).toMatchObject({ os: 'linux' })
  })

  test('waiting installations are listed and can be canceled', async () => {
    data({ enrollments: [waitingWeb] })
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    const table = await screen.findByRole('region', { name: 'Waiting for agents' })
    expect(table).toHaveTextContent('web-1')
    expect(table).toHaveTextContent('Windows (service)')
    record('delete', '/agent-enrollments/7')
    await user.click(within(table).getByRole('button', { name: 'Cancel web-1' }))
    const confirm = await screen.findByRole('dialog', { name: 'Cancel agent installation' })
    await user.click(within(confirm).getByRole('button', { name: 'Cancel agent installation' }))
    expect(await screen.findByText('Installation of the agent on “web-1” canceled.')).toBeInTheDocument()
    expect(latest()).toMatchObject({ method: 'DELETE', path: '/agent-enrollments/7' })
  })
})

describe('Pairing', () => {
  test('?pair=1 opens the dialog and removes the parameter', async () => {
    data()
    await show('/admin/servers?pair=1', 'Servers')
    expect(await screen.findByRole('dialog', { name: 'Pair server' })).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/admin/servers'))
  })

  test('pairing with a code sends {name, pairing_code}; "pairing_token_invalid" appears at the field without sign-out', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'moni-pair-v1:abc')
    expect(dialog).toHaveTextContent('python -m moni.cli pair code')
    record('post', '/servers', () => problem(401, 'Invalid pairing token', 'pairing_token_invalid'))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(within(dialog).getByLabelText('Pairing code')).toHaveAttribute('aria-invalid', 'true'))
    await waitFor(() => expect(within(dialog).getByLabelText('Pairing code')).toHaveFocus())
    expect(latest().body).toEqual({ name: 'delta', pairing_code: 'moni-pair-v1:abc' })
    expect(within(dialog).getByLabelText('Pairing code')).toHaveAccessibleDescription(/Invalid pairing token/)
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument() // not additionally at the top of the form
    expect(location()).toBe('/admin/servers') // no sign-out
    expect(screen.getByRole('heading', { level: 1, name: 'Servers' })).toBeInTheDocument()
  })

  test('success closes the dialog, reloads the list and reports it', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'moni-pair-v1:abc')
    await user.type(within(dialog).getByLabelText('URL (optional)'), 'https://delta.example.test:8443')
    record('post', '/servers', () => HttpResponse.json({ ...serverOne, id: 20, name: 'delta' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(await screen.findByText('Server paired.')).toBeInTheDocument()
    expect(latest().body).toEqual({ name: 'delta', pairing_code: 'moni-pair-v1:abc', url: 'https://delta.example.test:8443' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('an agent that connects to the manager gets its push token once, with the .env lines', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: /Agent connects to the manager/ }))
    expect(within(dialog).queryByLabelText('Pairing code')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Name'), 'edge')
    record('post', '/servers', () => HttpResponse.json({ ...serverOne, id: 21, name: 'edge', url: null, connection: 'push', push_token: 'moni_push_secret' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Add server' }))
    expect(latest().body).toEqual({ name: 'edge', connection: 'push' })
    expect(await within(dialog).findByRole('heading', { name: 'Push token for edge' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent(`MONI_PUSH_URL=${window.location.origin}`)
    expect(dialog).toHaveTextContent('MONI_PUSH_TOKEN=moni_push_secret')
    await user.click(within(dialog).getByRole('checkbox', { name: 'I have stored the token safely' }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Server added. It appears once the agent sends.')).toBeInTheDocument()
    expect(screen.queryByText(/moni_push_secret/)).not.toBeInTheDocument()
  })

  test('renewing the push token shows the new one once', async () => {
    data({ server: [{ ...serverOne, url: null, connection: 'push' }] })
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    expect(await screen.findByText('Agent · connects to the manager')).toBeInTheDocument()
    await chooseAction(user, 'Renew token', serverOne.name)
    record('post', `/servers/${serverOne.id}/push-token`, () => HttpResponse.json({ push_token: 'moni_push_new' }))
    const confirm = await screen.findByRole('dialog', { name: 'Renew push token' })
    await user.click(within(confirm).getByRole('button', { name: 'Renew token' }))
    const shown = await screen.findByRole('dialog', { name: `Push token for ${serverOne.name}` })
    expect(shown).toHaveTextContent('MONI_PUSH_TOKEN=moni_push_new')
  })

  test('other errors appear at the top of the form', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'delta')
    await user.type(within(dialog).getByLabelText('Pairing code'), 'x')
    record('post', '/servers', () => problem(409, 'Name or address is already taken'))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Name or address is already taken')
    expect(within(dialog).getByLabelText('Pairing code')).not.toHaveAttribute('aria-invalid')
  })

  test('token mode shows the proxy warning and sends token, URL and headers', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('Only use behind a trusted proxy.')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    expect(within(dialog).getByText('Only use behind a trusted proxy.')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Pairing code')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Name'), 'proxy')
    await user.type(within(dialog).getByLabelText('Agent URL'), 'https://agent.example.test')
    const tokenField = within(dialog).getByLabelText('Agent token')
    expect(tokenField).toHaveAttribute('type', 'password')
    await user.type(tokenField, 'secret')
    await user.click(within(dialog).getByRole('button', { name: 'Add header' }))
    expect(within(dialog).getByRole('button', { name: 'Remove header 1' })).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Header name 1'), 'X-Access')
    const value = within(dialog).getByLabelText('Header value 1')
    expect(value).toHaveAttribute('type', 'password')
    await user.type(value, 'abc')
    record('post', '/servers', () => HttpResponse.json({ ...serverOne, id: 21 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(1))
    expect(latest().body).toEqual({ name: 'proxy', url: 'https://agent.example.test', token: 'secret', headers: { 'X-Access': 'abc' } })
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument() // https: no plain-text warning
  })

  test('token mode with http:// warns clearly and sends only after explicit confirmation (N6)', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await user.click(await screen.findByRole('button', { name: 'Pair server' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    await user.type(within(dialog).getByLabelText('Name'), 'lan')
    await user.type(within(dialog).getByLabelText('Agent URL'), 'HTTP://192.168.1.5:9810')
    await user.type(within(dialog).getByLabelText('Agent token'), 'secret')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/plain text/)
    record('post', '/servers', () => HttpResponse.json({ ...serverOne, id: 22 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    expect(byMethod('POST')).toHaveLength(0)
    await user.click(within(dialog).getByRole('checkbox', { name: /use http:\/\/ anyway/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Pair server' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(1))
  })
})

describe('Agent tokens', () => {
  test('list, create with one-time value and revoke with confirmation; 404 says "Agent token not found"', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Servers')
    await chooseAction(user, 'Agent tokens', 'sau-index')
    const dialog = await screen.findByRole('dialog', { name: 'Agent tokens of sau-index' })
    expect(await within(dialog).findByRole('row', { name: /Prometheus/ })).toHaveTextContent('Read')

    record('post', '/servers/11/agent-tokens', () => HttpResponse.json({ id: 'a2', name: 'Grafana', scope: 'read', created_at: null, expires_at: null, token: 'agent-secret-123' }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    await user.type(within(dialog).getByLabelText('Name'), 'Grafana')
    await user.type(within(dialog).getByLabelText('Expires in days (optional)'), '30')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('agent-secret-123')).toBeInTheDocument()
    expect(latest().body).toEqual({ name: 'Grafana', expires_days: 30 })
    await user.keyboard('{Escape}') // a displayed token cannot be dismissed
    expect(within(dialog).getByText('agent-secret-123')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    expect(screen.queryByText('agent-secret-123')).not.toBeInTheDocument()
    await user.keyboard('{Escape}') // after confirming, Esc closes again
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await chooseAction(user, 'Agent tokens', 'sau-index')
    expect(await within(dialog).findByRole('row', { name: /Prometheus/ })).toBeInTheDocument()

    record('delete', '/servers/11/agent-tokens/a1', () => problem(404, 'Agent token not found'))
    await user.click(within(dialog).getByRole('button', { name: /Revoke Prometheus/ }))
    expect(within(dialog).getByText(/Revoke token “Prometheus”\?/)).toBeInTheDocument()
    expect(byMethod('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Agent token not found')

    record('delete', '/servers/11/agent-tokens/a1')
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(await within(dialog).findByText('Token “Prometheus” revoked.')).toBeInTheDocument()
    expect(within(dialog).getByRole('group', { name: 'Agent tokens of sau-index' })).toHaveFocus() // the confirmation is gone, the focus stays in the dialog
  })
})

describe('API tokens', () => {
  test('shows creator and last use; a cleared expiry explicitly sends null (N7)', async () => {
    data({ tokens: [token('t1', { created_by: 'admin@example.org', last_used_at: '2026-11-15T10:00:00Z' }), token('t2')] })
    const user = userEvent.setup()
    await show('/admin/tokens', 'API tokens')
    expect(await screen.findByRole('row', { name: /Token t1/ })).toHaveTextContent('admin@example.org')
    expect(screen.getByRole('row', { name: /Token t2/ })).toHaveTextContent('unknown (CLI or before 2.1)')
    expect(screen.getByRole('columnheader', { name: 'Last used' })).toBeInTheDocument()
    record('post', '/tokens', () => HttpResponse.json({ ...token('t3'), token: 'moni_NIE' }, { status: 201 }))
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Duration')
    await user.clear(within(dialog).getByLabelText('Expires in days'))
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    await waitFor(() => expect(latest().body).toEqual({ name: 'Duration', scope: 'read', expires_days: null }))
  })

  test('an API token appears once; after closing neither in the DOM nor in the query cache', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/tokens', 'API tokens')
    expect(await screen.findByRole('row', { name: /Token t1/ })).toHaveTextContent('Read')
    expect(screen.getByRole('row', { name: /Token t2/ })).toHaveTextContent('Admin')
    record('post', '/tokens', () => HttpResponse.json({ ...token('t3', { name: 'Skript' }), token: 'moni_VERY_SECRET_42' }, { status: 201 }))
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Skript')
    await user.selectOptions(within(dialog).getByLabelText('Scope'), 'Admin')
    const expiry = within(dialog).getByLabelText('Expires in days')
    expect(expiry).toHaveValue(90) // N7: default 90 days
    await user.clear(expiry)
    await user.type(expiry, '30')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('moni_VERY_SECRET_42')).toBeInTheDocument()
    expect(latest().body).toEqual({ name: 'Skript', scope: 'admin', expires_days: 30 })
    await user.click(within(dialog).getByRole('checkbox', { name: 'I have stored the token safely' }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.body.textContent).not.toContain('moni_VERY_SECRET_42')
    await waitFor(() => expect(qc.getMutationCache().getAll()).toHaveLength(0))
    const cache = JSON.stringify([qc.getQueryCache().getAll().map((q) => q.state.data), qc.getMutationCache().getAll().map((m) => m.state.data)])
    expect(cache).not.toContain('moni_VERY_SECRET_42')
    // open again: empty inputs, nothing left
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    expect(within(await screen.findByRole('dialog')).getByLabelText('Name')).toHaveValue('')
    expect(document.body.textContent).not.toContain('moni_VERY_SECRET_42')
  })

  test('Esc does not discard a displayed token; after confirming the dialog closes again', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/tokens', 'API tokens')
    record('post', '/tokens', () => HttpResponse.json({ ...token('t3'), token: 'moni_ESC_SECRET' }, { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create token' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Skript')
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(await within(dialog).findByText('moni_ESC_SECRET')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(dialog).getByText('moni_ESC_SECRET')).toBeInTheDocument()
    ;(dialog as HTMLDialogElement).close() // browser closes without cancel (second Esc without user action)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(within(dialog).getByText('moni_ESC_SECRET')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox', { name: 'I have stored the token safely' }))
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Create token' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('revoke asks first', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/tokens', 'API tokens')
    record('delete', '/tokens/t1')
    await user.click(await screen.findByRole('button', { name: /Revoke Token t1/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Revoke token “Token t1”?')
    expect(byMethod('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(byMethod('DELETE')).toHaveLength(1))
    expect(latest().path).toBe('/tokens/t1')
    expect(await screen.findByText('Token “Token t1” revoked.')).toBeInTheDocument()
  })

  test('a double click on revoke sends only one request', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/tokens', 'API tokens')
    record('delete', '/tokens/t1')
    await user.click(await screen.findByRole('button', { name: /Revoke Token t1/ }))
    const button = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' })
    act(() => { button.click(); button.click() }) // in the same tick, before the locked state is rendered
    expect(await screen.findByText('Token “Token t1” revoked.')).toBeInTheDocument()
    expect(byMethod('DELETE')).toHaveLength(1)
  })
})

describe('Users', () => {
  test('two-factor authentication can be made mandatory; an error keeps the old state', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    const box = await screen.findByRole('switch', { name: 'Required for all local accounts' })
    expect(box).not.toBeChecked()
    record('put', '/two-factor-policy', () => problem(503, 'Database busy, try again'))
    await user.click(box)
    expect(await screen.findByText('Database busy, try again')).toBeInTheDocument()
    expect(box).not.toBeChecked()
    record('put', '/two-factor-policy', () => HttpResponse.json({ required: true }))
    await user.click(box)
    expect(await screen.findByText('Two-factor authentication is now required.')).toBeInTheDocument()
    expect(box).toBeChecked()
    expect(latest()).toMatchObject({ path: '/two-factor-policy', body: { required: true } })
  })

  test('shows running and expired deadlines for the 2FA setup (N8)', async () => {
    data({ users: [users(1, { role: 'admin' }), users(2, { totp_enabled: false, enroll_until: '2999-01-01T00:00:00Z' }),
      users(3, { totp_enabled: false, enroll_until: '2020-01-01T00:00:00Z', enroll_expired: true }), users(4, { totp_enabled: false })] })
    await show('/admin/users', 'Users & access')
    expect(await screen.findByRole('row', { name: /Nutzer 2/ })).toHaveTextContent('not set up, deadline')
    expect(screen.getByRole('row', { name: /Nutzer 3/ })).toHaveTextContent('deadline passed, new password needed')
    expect(screen.getByRole('row', { name: /Nutzer 4/ })).toHaveTextContent(/not set up(?!,)/)
  })

  test('five user columns by default; email and kind on request', async () => {
    data()
    await show('/admin/users', 'Users & access')
    await screen.findByRole('row', { name: /Robin/ })
    expect(within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Role', '2FA', 'Status', 'Last sign-in', 'Actions'])
  })

  test('table with role, kind, 2FA and status', async () => {
    localStorage.setItem('moni.columns.users', JSON.stringify(['email', 'role', 'kind', 'twoFactor', 'status', 'lastSignIn']))
    data()
    await show('/admin/users', 'Users & access')
    const robin = await screen.findByRole('row', { name: /Robin/ })
    expect(robin).toHaveTextContent('Admin')
    expect(robin).toHaveTextContent('Local')
    expect(robin).toHaveTextContent('set up')
    expect(robin).toHaveTextContent('Active')
    expect(screen.getByRole('row', { name: /Nutzer 3/ })).toHaveTextContent('Locked')
    const oidc = screen.getByRole('row', { name: /Nutzer 4/ })
    expect(oidc).toHaveTextContent('OIDC')
    expect(oidc).toHaveTextContent('Disabled')
    const user = userEvent.setup()
    await openActions(user, 'Nutzer 4')
    expect(screen.getByRole('button', { name: 'Enable Nutzer 4' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Reset password/ })).not.toBeInTheDocument() // local accounts only
    await openActions(user, 'Nutzer 2')
    expect(screen.getByRole('button', { name: 'Disable Nutzer 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Unlock/ })).not.toBeInTheDocument()
    await openActions(user, 'Nutzer 3')
    expect(screen.getByRole('button', { name: 'Unlock Nutzer 3' })).toBeInTheDocument()
  })

  test('create: initial password only for local accounts', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    record('post', '/users', () => HttpResponse.json(users(9), { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create user' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Email address'), 'new@example.test')
    await user.type(within(dialog).getByLabelText('Name'), 'New')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Viewer')
    await user.type(within(dialog).getByLabelText('Initial password'), 'Start-Password-1')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(1))
    expect(latest().body).toEqual({ email: 'new@example.test', name: 'New', role: 'viewer', kind: 'local', password: 'Start-Password-1' })
    expect(await screen.findByText('User created.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Create user' }))
    const d2 = await screen.findByRole('dialog')
    await user.selectOptions(within(d2).getByLabelText('Account type'), 'OIDC')
    expect(within(d2).queryByLabelText('Initial password')).not.toBeInTheDocument()
    await user.type(within(d2).getByLabelText('Email address'), 'sso@example.test')
    expect(await within(d2).findByLabelText('SSO provider')).toHaveValue('keycloak') // the only provider is preselected
    await user.click(within(d2).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(2))
    expect(latest().body).toEqual({ email: 'sso@example.test', name: '', role: 'viewer', kind: 'oidc', oidc_provider: 'keycloak' })
  })

  test('OIDC account: with several providers the choice is required (N2)', async () => {
    data({ oidc: { public_url: 'https://moni.example.org', providers: [{ id: 'keycloak', label: 'Keycloak' }, { id: 'google', label: 'Google' }] } })
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    record('post', '/users', () => HttpResponse.json(users(9), { status: 201 }))
    await user.click(await screen.findByRole('button', { name: 'Create user' }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Account type'), 'OIDC')
    await user.type(within(dialog).getByLabelText('Email address'), 'sso@example.test')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    expect(byMethod('POST')).toHaveLength(0)
    await user.selectOptions(await within(dialog).findByLabelText('SSO provider'), 'Google')
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(1))
    expect(latest().body).toMatchObject({ kind: 'oidc', oidc_provider: 'google' })
  })

  test('last admin: the API message appears unchanged in the dialog', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    record('patch', '/users/1', () => problem(409, 'The last active admin cannot be removed, demoted or disabled'))
    await chooseAction(user, 'Disable', 'Robin')
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Robin can no longer sign in')
    expect(byMethod('PATCH')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The last active admin cannot be removed, demoted or disabled')
    expect(latest().body).toEqual({ disabled: true })
  })

  test('change role, password, 2FA, unlock and delete', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    record('patch', '/users/2', () => HttpResponse.json(users(2, { role: 'admin' })))
    await user.click(await screen.findByRole('button', { name: /Change role Nutzer 2/ }))
    let dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Admin')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(byMethod('PATCH')).toHaveLength(1))
    expect(latest().body).toEqual({ role: 'admin' })

    record('post', '/users/2/password')
    await chooseAction(user, 'Reset password', 'Nutzer 2')
    dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('New password'), 'New-Password-9')
    await user.click(within(dialog).getByRole('button', { name: 'Reset password' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(1))
    expect(latest().body).toEqual({ password: 'New-Password-9' })

    record('post', '/users/2/reset-2fa')
    await chooseAction(user, 'Reset 2FA', 'Nutzer 2')
    dialog = await screen.findByRole('dialog')
    expect(byMethod('POST')).toHaveLength(1)
    await user.click(within(dialog).getByRole('button', { name: 'Reset 2FA' }))
    await waitFor(() => expect(byMethod('POST')).toHaveLength(2))
    expect(latest().path).toBe('/users/2/reset-2fa')

    record('post', '/users/3/unlock')
    await chooseAction(user, 'Unlock', 'Nutzer 3')
    await waitFor(() => expect(latest().path).toBe('/users/3/unlock'))

    record('delete', '/users/2')
    await chooseAction(user, 'Delete', 'Nutzer 2')
    dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Nutzer 2 will be deleted. This cannot be undone.')
    expect(byMethod('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(byMethod('DELETE')).toHaveLength(1))
  })

  test('changing your own role reloads the session', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/users', 'Users & access')
    record('patch', '/users/1', () => HttpResponse.json(users(1, { name: 'Robin' })))
    await user.click(await screen.findByRole('button', { name: /Change role Robin/ }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'Viewer')
    server.use(sessionResponse({ ...sessionAdmin, user: { ...sessionAdmin.user!, role: 'viewer' } }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Permission denied' })).toBeInTheDocument()
  })
})

describe('Audit', () => {
  test('audit details are rendered as text (fixture with <script> in the target)', async () => {
    data({ audit: () => ({ entries: [entry(5, { target: '<script>window.boese=1</script>', details: { html: '<img src=x onerror=alert(1)>' } })], next_before: null }) })
    const { container } = await show('/admin/audit', 'Audit log')
    const row = await screen.findByRole('row', { name: /user\.created/ })
    expect(row).toHaveTextContent('User created')
    expect(row).toHaveTextContent('<script>window.boese=1</script>')
    expect(row).toHaveTextContent('html <img src=x onerror=alert(1)>')
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(row).toHaveTextContent('192.0.2.7')
    expect(row).toHaveTextContent('robin@example.test')
  })

  test('readable events, own account, changed fields and day groups', async () => {
    const today = new Date().toISOString()
    data({ audit: () => ({ entries: [
      entry(3, { ts: today, actor: 'user:robin@example.test', action: 'login.failure', target: 'robin@example.test', details: null }),
      entry(2, { ts: today, actor: 'token:t1', action: 'rule.updated', target: 'Disk', details: ['threshold', 'duration_seconds'] }),
      entry(1, { ts: '2026-11-10T09:00:00Z', actor: 'cli', action: 'future.event', target: null, ip: null, details: { enabled: false } }),
    ], next_before: null }) })
    await show('/admin/audit', 'Audit log')
    const failed = await screen.findByRole('row', { name: /Sign-in failed/ })
    expect(failed).toHaveTextContent('Own account')
    const rule = screen.getByRole('row', { name: /Alert rule changed/ })
    expect(rule).toHaveTextContent('API token t1')
    expect(rule).toHaveTextContent('Changed threshold, duration_seconds')
    const unknown = screen.getByRole('row', { name: /future\.event/ })
    expect(unknown).toHaveTextContent('Command line')
    expect(unknown).toHaveTextContent('Enabled no')
    expect(screen.getByRole('rowheader', { name: 'Today' })).toBeInTheDocument()
  })

  test('before/after values, hidden secrets, new events and the export link', async () => {
    data({ audit: () => ({ entries: [
      entry(3, { action: 'rule.updated', target: 'CPU', details: { changes: { warning: { from: 70, to: 80 }, enabled: { from: true, to: false } } } }),
      entry(2, { action: 'channel.updated', target: 'Hook', details: { changes: { url: { hidden: true } } } }),
      entry(1, { actor: 'system', action: 'system.started', target: null, ip: null, details: { version: '3.0.0', previous: '3.0.0-rc.6' } }),
    ], next_before: null }) })
    const user = userEvent.setup()
    await show('/admin/audit', 'Audit log')
    const rule = await screen.findByRole('row', { name: /Alert rule changed/ })
    expect(rule).toHaveTextContent('Warning 70 → 80')
    expect(rule).toHaveTextContent('Enabled yes → no')
    expect(screen.getByRole('row', { name: /Alert channel changed/ })).toHaveTextContent('URL changed (value hidden)')
    const start = screen.getByRole('row', { name: /Manager started/ })
    expect(start).toHaveTextContent('moni (automatic)')
    expect(start).toHaveTextContent('Previous 3.0.0-rc.6')
    expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', '/api/v1/audit/export')
    await user.click(within(screen.getByRole('group', { name: 'Filter by area' })).getByRole('button', { name: 'System' }))
    await waitFor(() => expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', '/api/v1/audit/export?category=system'))
  })

  test('area filter and search go to the server', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/audit', 'Audit log')
    await screen.findAllByRole('row', { name: /user\.created/ })
    const filter = screen.getByRole('group', { name: 'Filter by area' })
    expect(within(filter).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(filter).getByRole('button', { name: 'Users' }))
    await waitFor(() => expect(latest().url.searchParams.get('category')).toBe('users'))
    expect(within(filter).getByRole('button', { name: 'Users' })).toHaveAttribute('aria-pressed', 'true')
    await user.type(screen.getByRole('searchbox', { name: 'Search log' }), 'srv')
    await waitFor(() => expect(latest().url.searchParams.get('q')).toBe('srv'))
    expect(latest().url.searchParams.get('category')).toBe('users')
  })

  test('load older pages with before=next_before', async () => {
    data({ audit: (url) => (url.searchParams.get('before') === '2' ? { entries: [entry(1, { action: 'login.ok' })], next_before: null } : { entries: [entry(3), entry(2)], next_before: 2 }) })
    const user = userEvent.setup()
    await show('/admin/audit', 'Audit log')
    await screen.findAllByRole('row', { name: /user\.created/ })
    expect(calls[0]!.url.searchParams.get('limit')).toBe('50')
    expect(calls[0]!.url.searchParams.has('before')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Load older' }))
    expect(await screen.findByRole('row', { name: /login\.ok/ })).toBeInTheDocument()
    expect(screen.getAllByRole('row', { name: /user\.created/ })).toHaveLength(2) // appended
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()
    // returning to the tab does not reload all paged pages
    const n = calls.length
    act(() => { window.dispatchEvent(new Event('visibilitychange')) })
    await new Promise((r) => setTimeout(r, 50))
    expect(calls).toHaveLength(n)
  })
})

describe('SSO providers', () => {
  test('shows the redirect URI per provider with a copy button', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/sso', 'Users & access')
    const card = (await screen.findByRole('heading', { level: 3, name: 'Keycloak' })).closest('li')!
    expect(card).toHaveTextContent('https://moni.example.org/api/v1/auth/oidc/callback/keycloak')
    expect(card).toHaveTextContent('https://sso.example.org/realms/x')
    expect(screen.getByLabelText('Public URL')).toHaveValue('https://moni.example.org')
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText: write } }) // after userEvent.setup(), which replaces the clipboard
    await user.click(within(card).getByRole('button', { name: /^Copy/ }))
    expect(write).toHaveBeenCalledWith('https://moni.example.org/api/v1/auth/oidc/callback/keycloak')
    expect(await screen.findByText('Redirect URI copied.')).toBeInTheDocument()
  })

  test('save the public URL (PUT /auth/oidc/public-url)', async () => {
    data({ oidc: { public_url: null, providers: [] } })
    const user = userEvent.setup()
    await show('/admin/sso', 'Users & access')
    expect(await screen.findByText('No SSO providers yet.')).toBeInTheDocument()
    record('put', '/auth/oidc/public-url', () => HttpResponse.json({ public_url: 'https://moni.example.org' }))
    await user.type(screen.getByLabelText('Public URL'), 'https://moni.example.org')
    await user.click(screen.getByRole('button', { name: 'Save URL' }))
    await waitFor(() => expect(byMethod('PUT')).toHaveLength(1))
    expect(latest().body).toEqual({ public_url: 'https://moni.example.org' })
    expect(await screen.findByText('Public URL saved.')).toBeInTheDocument()
  })

  test('creating a provider asks for the ID; editing leaves the secret empty and then does not send it', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/sso', 'Users & access')
    record('put', '/auth/oidc/providers/gitlab', () => HttpResponse.json({ id: 'gitlab', label: 'GitLab' }))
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
    await waitFor(() => expect(byMethod('PUT')).toHaveLength(1))
    expect(latest().body).toEqual({ issuer: 'https://gitlab.example.org', client_id: 'abc', client_secret: 'hunter2', label: 'GitLab' })

    record('put', '/auth/oidc/providers/keycloak', () => HttpResponse.json({ id: 'keycloak', label: 'Keycloak 2' }))
    await user.click(await screen.findByRole('button', { name: /Edit Keycloak/ }))
    dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('ID')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Issuer')).toHaveValue('https://sso.example.org/realms/x')
    expect(within(dialog).getByLabelText('Client secret')).toHaveValue('')
    await user.clear(within(dialog).getByLabelText('Label'))
    await user.type(within(dialog).getByLabelText('Label'), 'Keycloak 2')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(byMethod('PUT')).toHaveLength(2))
    expect(latest().body).toEqual({ issuer: 'https://sso.example.org/realms/x', client_id: 'moni', label: 'Keycloak 2' })
  })

  test('delete asks first; API errors on save appear in the form', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/sso', 'Users & access')
    record('delete', '/auth/oidc/providers/keycloak')
    await user.click(await screen.findByRole('button', { name: /Delete Keycloak/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Delete provider “Keycloak”?')
    expect(byMethod('DELETE')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(byMethod('DELETE')).toHaveLength(1))
  })
})

describe('Access and accessibility', () => {
  test.each(['/admin/servers', '/admin/users', '/admin/tokens', '/admin/audit', '/admin/sso', '/admin/help'])('a viewer gets "Permission denied" on %s', async (path) => {
    data()
    await show(path, 'Permission denied', sessionViewer)
  })

  test.each([
    ['/admin/servers', 'Servers', 'sau-index'],
    ['/admin/users', 'Users & access', 'Robin'],
    ['/admin/tokens', 'API tokens', 'Token t1'],
    ['/admin/audit', 'Audit log', 'user.created'],
    ['/admin/sso', 'Users & access', 'Keycloak'],
    ['/admin/help', 'Help', 'moni 3.0.3'],
  ])('administration without axe violations: %s', async (path, h1, wait) => {
    data()
    const { container } = await show(path, h1)
    await screen.findAllByText(new RegExp(wait))
    expect(await axe(container)).toHaveNoViolations()
  })

  test('dialogs without axe violations (pairing in token mode, create token)', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers?pair=1', 'Servers')
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: 'With token, without mTLS' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add header' }))
    expect(await axe(document.body)).toHaveNoViolations()
  })
})
