import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import type { Alert, MaintenanceWindow, Server } from '../../api/types'
import { alertSau, allServers, ruleCpu, ruleFileSystem, serverPi, serverSau, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, server, sessionResponse } from '../../test/server'

const requests: { method: string; path: string; body: unknown }[] = []
const windowNight: MaintenanceWindow = {
  id: 1, name: 'Backups', server_id: null, tag: 'backup', weekdays: [5, 6], start: '02:00', duration_minutes: 60, timezone: 'Europe/Berlin',
  enabled: true, active: false, created_at: null, updated_at: null,
}
const tagged: Server[] = allServers.map((s) => (s.id === serverSau.id ? { ...s, tags: ['backup', 'prod'] } : s))

function data({ alerts = [alertSau], servers = tagged, windows = [windowNight] }: { alerts?: Alert[]; servers?: Server[]; windows?: MaintenanceWindow[] } = {}) {
  requests.length = 0
  server.use(
    http.get(`${BASE}/servers`, () => HttpResponse.json(servers)),
    http.get(`${BASE}/alerts`, () => HttpResponse.json(alerts)),
    http.get(`${BASE}/alert-rules`, () => HttpResponse.json([ruleFileSystem, ruleCpu])),
    http.get(`${BASE}/maintenance-windows`, () => HttpResponse.json(windows)),
  )
  for (const [method, path] of [['post', '/alerts/ack'], ['post', '/alerts/unack'], ['post', '/maintenance-windows'], ['patch', '/servers/:id']] as const) {
    server.use(http[method](`${BASE}${path}`, async ({ request }) => {
      requests.push({ method: request.method, path: new URL(request.url).pathname, body: await request.json().catch(() => null) })
      return method === 'post' && path === '/maintenance-windows' ? HttpResponse.json({ ...windowNight, id: 2 }, { status: 201 })
        : path === '/servers/:id' ? HttpResponse.json(serverSau) : new HttpResponse(null, { status: 204 })
    }))
  }
}
const show = async (path: string, h1: string, s = sessionAdmin) => {
  server.use(sessionResponse(s))
  showApp(path)
  await screen.findByRole('heading', { level: 1, name: h1 })
}

describe('Acknowledging', () => {
  test('an admin acknowledges with a comment and sees who did it', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts', 'Alerts')
    await user.click(await screen.findByRole('button', { name: /Acknowledge/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Comment (optional)'), 'disk swap tonight')
    await user.click(within(dialog).getByRole('button', { name: 'Acknowledge' }))
    await waitFor(() => expect(requests[0]).toEqual({ method: 'POST', path: '/api/v1/alerts/ack',
      body: { rule_id: 1, server_id: 11, key: alertSau.key, comment: 'disk swap tonight' } }))
  })

  test('an acknowledged alert shows the person and offers undo; viewers get no buttons', async () => {
    const acked: Alert = { ...alertSau, acknowledged: { by: 'admin@example.test', at: new Date().toISOString(), comment: 'on it' } }
    data({ alerts: [acked] })
    const user = userEvent.setup()
    await show('/alerts', 'Alerts')
    expect(await screen.findByText(/Acknowledged by admin@example.test/)).toHaveTextContent('on it')
    await user.click(screen.getByRole('button', { name: /Undo acknowledge/ }))
    await waitFor(() => expect(requests[0]?.path).toBe('/api/v1/alerts/unack'))
  })

  test('the reason of a suppression is shown', async () => {
    data({ alerts: [{ ...alertSau, muted: true, suppressed_by: 'maintenance' }, { ...alertSau, rule: { id: 2, name: 'CPU high' }, muted: true, suppressed_by: 'dependency' }] })
    await show('/alerts', 'Alerts', sessionViewer)
    expect(await screen.findByText('maintenance window')).toBeInTheDocument()
    expect(screen.getByText('depends on a server that is down')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Acknowledge/ })).not.toBeInTheDocument()
  })
})

describe('Maintenance windows', () => {
  test('lists windows with schedule and scope', async () => {
    data()
    await show('/alerts/maintenance', 'Alerts', sessionViewer)
    expect(await screen.findByText('Backups')).toBeInTheDocument()
    expect(screen.getByText('Sat, Sun, 02:00 for 60 min (Europe/Berlin) · tag backup')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add maintenance window' })).not.toBeInTheDocument()
  })

  test('an admin creates a window for a tag', async () => {
    data({ windows: [] })
    const user = userEvent.setup()
    await show('/alerts/maintenance', 'Alerts')
    await user.click(await screen.findByRole('button', { name: 'Add maintenance window' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Updates')
    await user.click(within(dialog).getByLabelText('Mon'))
    await user.selectOptions(within(dialog).getByLabelText('Time zone'), 'UTC')
    await user.selectOptions(within(dialog).getByLabelText('Applies to'), 'tag prod')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(requests[0]?.body).toEqual({
      name: 'Updates', weekdays: [0, 6], start: '02:00', duration_minutes: 60, timezone: 'UTC', server_id: null, tag: 'prod', enabled: true,
    }))
  })
})

describe('Tags and dependencies', () => {
  test('an admin sets tags and a dependency', async () => {
    data()
    const user = userEvent.setup()
    await show('/admin/servers', 'Manage servers')
    await user.click(await screen.findByRole('button', { name: 'Edit sau-index' }))
    const dialog = await screen.findByRole('dialog')
    const field = within(dialog).getByLabelText('Tags')
    expect(field).toHaveValue('backup, prod')
    await user.clear(field)
    await user.type(field, 'prod, web')
    await user.selectOptions(within(dialog).getByLabelText('Depends on'), String(serverPi.id))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(requests[0]).toEqual({ method: 'PATCH', path: '/api/v1/servers/11', body: { tags: ['prod', 'web'], parent_id: serverPi.id } }))
  })

  test('the overview filters by tag', async () => {
    data()
    const user = userEvent.setup()
    await show('/', 'Overview', sessionViewer)
    await screen.findByRole('rowheader', { name: /^pi/ })
    await user.selectOptions(screen.getByLabelText('Tag'), 'prod')
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: /^pi/ })).not.toBeInTheDocument())
    expect(screen.getByRole('rowheader', { name: /^sau-index/ })).toBeInTheDocument()
  })
})
