import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { allServers, emailChannel, ruleCpu, ruleFileSystem, sessionAdmin, webhookChannel } from '../test/fixtures'
import { openActions } from '../test/actions'
import { showApp } from '../test/render'
import { BASE, server, sessionResponse } from '../test/server'

// Every list with deletable entries: the focus must not get lost with the entry, and the message names it.
interface List { menu?: boolean; path: string; h1: string; get: string; entries: { id: number | string }[]; names: [string, string]; button: string; confirm?: string; message: string; body?: (e: object[]) => object }

const dates = { created_at: '2026-11-01T08:00:00Z', updated_at: '2026-11-01T08:00:00Z', expires_at: null }
const user = (id: number, name: string) => ({
  ...dates, id, email: `u${id}@example.org`, name, role: 'viewer', kind: 'local', totp_enabled: true, disabled: false, locked: false, enroll_until: null, enroll_expired: false,
  oidc_bound: false, oidc_issuer: null, last_login: null,
})
const check = (id: number, name: string) => ({
  ...dates, id, name, kind: 'tcp', target: 'db.example.org:5432', config: { tls: false, verify_tls: true }, interval_seconds: 60, timeout_seconds: 10, server_id: null, enabled: true,
  last_run: null, last_ok: null, last_seconds: null, last_error: null, cert_not_after: null, cert_days_left: null, status: 'up', uptime_24h: null, uptime_30d: null,
})
const maintenance = (id: number, name: string) => ({
  ...dates, id, name, server_id: null, tag: null, weekdays: [5, 6], start: '02:00', duration_minutes: 60, timezone: 'Europe/Berlin', enabled: true, active: false,
})
const provider = (id: string, label: string) => ({ id, label, issuer: 'https://sso.example.org', client_id: 'moni', client_secret_set: true })
const waiting = (id: number, name: string) => ({ ...dates, id, name, os: 'linux', url: `https://${name}.example.org:9810`, expires_at: '2026-12-31T00:00:00Z' })
const remote = allServers.filter((s) => !s.is_local).slice(0, 2)

const LISTS: [string, List][] = [
  ['alert rules', { menu: true, path: '/alerts/rules', h1: 'Alerts', get: '/alert-rules', entries: [ruleFileSystem, ruleCpu], names: [ruleFileSystem.name, ruleCpu.name], button: 'Delete', message: 'Rule “{name}” deleted.' }],
  ['alert channels', { path: '/alerts/channels', h1: 'Alerts', get: '/alert-channels', entries: [webhookChannel, emailChannel], names: [webhookChannel.name, emailChannel.name], button: 'Delete', message: 'Channel “{name}” deleted.' }],
  ['maintenance windows', { menu: true, path: '/alerts/maintenance', h1: 'Alerts', get: '/maintenance-windows', entries: [maintenance(1, 'Backup'), maintenance(2, 'Updates')], names: ['Backup', 'Updates'], button: 'Delete', message: 'Maintenance window “{name}” deleted.' }],
  ['checks', { menu: true, path: '/checks', h1: 'Service checks', get: '/checks', entries: [check(1, 'Website'), check(2, 'Database')], names: ['Website', 'Database'], button: 'Delete', message: 'Check “{name}” deleted.' }],
  ['users', { menu: true, path: '/admin/users', h1: 'Users & access', get: '/users', entries: [user(1, 'Ada'), user(2, 'Grace')], names: ['Ada', 'Grace'], button: 'Delete', message: 'User “{name}” deleted.' }],
  ['API tokens', { path: '/admin/tokens', h1: 'API tokens', get: '/tokens', entries: ['Grafana', 'Backup'].map((name, i) => ({ ...dates, id: `t${i}`, name, scope: 'read', created_by: null, last_used_at: null })), names: ['Grafana', 'Backup'], button: 'Revoke', message: 'Token “{name}” revoked.' }],
  ['servers', { menu: true, path: '/admin/servers', h1: 'Servers', get: '/servers', entries: remote, names: [remote[0]!.name, remote[1]!.name], button: 'Remove', message: 'Server “{name}” removed.' }],
  ['waiting installations', { path: '/admin/servers', h1: 'Servers', get: '/agent-enrollments', entries: [waiting(1, 'web-1'), waiting(2, 'web-2')], names: ['web-1', 'web-2'], button: 'Cancel', confirm: 'Cancel agent installation', message: 'Installation of the agent on “{name}” canceled.' }],
  ['SSO providers', { path: '/admin/sso', h1: 'Users & access', get: '/auth/oidc/providers', entries: [provider('a', 'Keycloak'), provider('b', 'Entra')], names: ['Keycloak', 'Entra'], button: 'Delete', message: 'Provider “{name}” deleted.', body: (providers) => ({ public_url: 'https://moni.example.org', providers }) }],
]

// The button that is always visible in the entry's row: the menu, or the delete button itself.
const handle = (l: List, i: 0 | 1) => new RegExp(l.menu ? `^More actions for ${l.names[i]}$` : `^${l.button} ?${l.names[i]}$`)

// Serves the list, deletes entry i in the interface and waits until it is gone.
async function remove(l: List, entries: List['entries'], i: 0 | 1) {
  let current = entries
  server.use(
    sessionResponse(sessionAdmin),
    ...['/servers', '/alerts', '/alert-rules', '/alert-channels', '/agent-enrollments'].filter((p) => p !== l.get).map((p) => http.get(`${BASE}${p}`, () => HttpResponse.json([]))),
    http.get(`${BASE}/alert-settings`, () => HttpResponse.json({ remind_minutes: 240 })),
    http.get(`${BASE}${l.get}`, () => HttpResponse.json(l.body ? l.body(current) : current)),
    http.delete(`${BASE}${l.get}/:id`, ({ params }) => { current = current.filter((e) => String(e.id) !== params.id); return new HttpResponse(null, { status: 204 }) }),
  )
  const u = userEvent.setup()
  showApp(l.path)
  await screen.findByRole('heading', { level: 1, name: l.h1 })
  if (l.menu) await openActions(u, l.names[i])
  await u.click(await screen.findByRole('button', { name: new RegExp(`^${l.button} ?${l.names[i]}$`) }))
  await u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: l.confirm ?? l.button }))
  await waitFor(() => expect(screen.queryByRole('button', { name: handle(l, i) })).not.toBeInTheDocument())
}

describe.each(LISTS)('Deleting from the list of %s', (_, l) => {
  test('names the entry and moves the focus to the next one', async () => {
    await remove(l, l.entries, 0)
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain(l.message.replace('{name}', l.names[0]))
    await waitFor(() => expect(screen.getByRole('button', { name: handle(l, 1) }).closest('tr, li')).toHaveFocus())
  })

  test('moves the focus out of an empty list to the table or the page title', async () => {
    await remove(l, l.entries.slice(0, 1), 0)
    await waitFor(() => expect(document.body).not.toHaveFocus())
    expect([screen.getByRole('heading', { level: 1 }), ...screen.queryAllByRole('region')]).toContain(document.activeElement)
  })
})
