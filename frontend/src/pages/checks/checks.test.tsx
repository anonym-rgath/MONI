import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Check } from '../../api/types'
import { allServers, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'

const website: Check = {
  id: 1, name: 'Website', kind: 'http', target: 'https://www.example.org/health',
  config: { expected_status: '200-399', keyword: null, verify_tls: true, follow_redirects: true },
  interval_seconds: 60, timeout_seconds: 10, server_id: null, enabled: true, created_at: '2026-12-16T08:00:00Z',
  updated_at: '2026-12-16T08:00:00Z', last_run: '2026-12-16T08:00:00Z', last_ok: true, last_seconds: 0.25,
  last_error: null, cert_not_after: '2027-01-15T00:00:00Z', cert_days_left: 30.4, status: 'up', uptime_24h: 99.5, uptime_30d: 100,
}
const dbPort: Check = {
  ...website, id: 2, name: 'Database', kind: 'tcp', target: 'db.example.org:5432', config: { tls: false, verify_tls: true },
  last_ok: false, last_seconds: null, last_error: 'Connection refused', status: 'down', cert_days_left: null, cert_not_after: null,
}

const bodies: unknown[] = []
function data(checks: Check[] = [website, dbPort]) {
  bodies.length = 0
  server.use(
    http.get(`${BASE}/servers`, () => HttpResponse.json(allServers)),
    http.get(`${BASE}/checks`, () => HttpResponse.json(checks)),
  )
}
const show = async (s = sessionAdmin) => {
  server.use(sessionResponse(s))
  const r = showApp('/checks')
  await screen.findByRole('heading', { level: 1, name: 'Service checks' })
  return r
}

describe('Checks', () => {
  test('lists checks with status, error, response time and uptime', async () => {
    data()
    await show()
    const region = await screen.findByRole('region', { name: 'Service checks' })
    const up = (await within(region).findByRole('rowheader', { name: /Website/ })).closest('tr')!
    expect(up).toHaveTextContent('Up')
    expect(up).toHaveTextContent('250 ms')
    expect(up).toHaveTextContent('99.5 %')
    const down = within(region).getByRole('rowheader', { name: /Database/ }).closest('tr')!
    expect(down).toHaveTextContent('Down')
    expect(down).toHaveTextContent('Connection refused')
    expect(down).toHaveTextContent('TCP port')
    // the sidebar counts failing checks
    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    expect(within(nav).getByRole('link', { name: /Service checks/ })).toHaveTextContent('1 failing')
  })

  test('empty list explains what checks are for', async () => {
    data([])
    await show()
    expect(await screen.findByText(/No checks yet/)).toBeInTheDocument()
  })

  test('viewers see no actions', async () => {
    data()
    await show(sessionViewer)
    await screen.findByRole('rowheader', { name: /Website/ })
    expect(screen.queryByRole('button', { name: 'Add check' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument()
  })

  test('adding a DNS check sends only the options of that kind', async () => {
    data([])
    server.use(http.post(`${BASE}/checks`, async ({ request }) => { bodies.push(await request.json()); return HttpResponse.json(website, { status: 201 }) }))
    const user = userEvent.setup()
    await show()
    await user.click(await screen.findByRole('button', { name: 'Add check' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'MX record')
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'dns')
    await user.type(within(dialog).getByLabelText('Name to resolve'), 'example.org')
    await user.selectOptions(within(dialog).getByLabelText('Record type'), 'MX')
    await user.type(within(dialog).getByLabelText(/Expected value/), 'mail.example.org')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      name: 'MX record', kind: 'dns', target: 'example.org', config: { record_type: 'MX', server: null, expected: 'mail.example.org' },
      interval_seconds: 60, timeout_seconds: 10, server_id: null, enabled: true,
    })
    expect(await screen.findByText(/Saved. The check runs/)).toBeInTheDocument()
  })

  test('editing sends only changed fields and shows API errors', async () => {
    data()
    server.use(http.patch(`${BASE}/checks/1`, async ({ request }) => {
      bodies.push(await request.json())
      return bodies.length === 1 ? problem(422, 'Interval must be between 30 and 3600 seconds', 'invalid_input') : HttpResponse.json(website)
    }))
    const user = userEvent.setup()
    await show()
    await user.click(await screen.findByRole('button', { name: /Edit.*Website/ }))
    const dialog = await screen.findByRole('dialog')
    const field = within(dialog).getByLabelText('Interval (seconds)')
    await user.clear(field)
    await user.type(field, '120')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('Interval must be between 30 and 3600 seconds')).toBeInTheDocument()
    expect(bodies[0]).toEqual({ interval_seconds: 120 })
  })

  test('no accessibility violations', async () => {
    data()
    const { container } = await show()
    await screen.findByRole('rowheader', { name: /Website/ })
    expect(await axe(container)).toHaveNoViolations()
  })
})
