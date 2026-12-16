import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { StatusPage, StatusPageSettings } from '../../api/types'
import { allServers, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, server, sessionResponse } from '../../test/server'
import { dayTone } from './StatusView'

const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 2 + i)).toISOString())
const page = (extra: Partial<StatusPage> = {}): StatusPage => ({
  title: 'Status', updated_at: '2026-12-01T12:00:00Z', overall: 'degraded', days, public: false,
  servers: [{ id: 1, name: 'pi', state: 'up', uptime_percent: 99.9, days: Array(30).fill(100), public: true }],
  checks: [{ id: 4, name: 'Website', state: 'down', uptime_percent: null, days: Array(30).fill(null), public: false }],
  ...extra,
})
const frame = [
  http.get(`${BASE}/servers`, () => HttpResponse.json(allServers)),
  http.get(`${BASE}/alerts`, () => HttpResponse.json([])),
  http.get(`${BASE}/checks`, () => HttpResponse.json([])),
]

describe('Status page', () => {
  test('day colors', () => {
    expect(dayTone(null)).toBe('bg-surface-2')
    expect(dayTone(100)).toBe('bg-ok')
    expect(dayTone(97)).toBe('bg-warn')
    expect(dayTone(50)).toBe('bg-crit')
  })

  test('viewers see the state without the public settings', async () => {
    server.use(sessionResponse(sessionViewer), ...frame, http.get(`${BASE}/status`, () => HttpResponse.json(page())))
    const { container } = showApp('/status')
    const servers = await screen.findByRole('region', { name: 'Servers' })
    expect(within(servers).getByRole('rowheader', { name: 'pi' }).closest('tr')).toHaveTextContent('piUp99.90 %')
    expect(within(screen.getByRole('region', { name: 'Service checks' })).getByRole('rowheader', { name: 'Website' }).closest('tr')).toHaveTextContent('WebsiteDown–')
    expect(screen.getByText('Some systems have problems')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Public page' })).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
  })

  test('admins pick entries and publish the page', async () => {
    const sent: StatusPageSettings[] = []
    server.use(
      sessionResponse(sessionAdmin), ...frame,
      http.get(`${BASE}/status`, () => HttpResponse.json(page())),
      http.get(`${BASE}/status-page`, () => HttpResponse.json({ public: false, title: 'Status', servers: [1], checks: [] })),
      http.put(`${BASE}/status-page`, async ({ request }) => {
        const body = await request.json() as StatusPageSettings
        sent.push(body)
        return HttpResponse.json(body)
      }),
    )
    const user = userEvent.setup()
    const { container } = showApp('/status')
    const pick = await screen.findByRole('checkbox', { name: 'Show Website on the public page' })
    expect(screen.getByRole('checkbox', { name: 'Show pi on the public page' })).toBeChecked()
    await user.click(pick)
    await user.click(screen.getByRole('checkbox', { name: 'Publish the status page without sign-in' }))
    await user.clear(screen.getByRole('textbox', { name: 'Title of the public page' }))
    await user.type(screen.getByRole('textbox', { name: 'Title of the public page' }), 'Home lab')
    await user.click(screen.getByRole('button', { name: 'Save public page' }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(sent).toEqual([{ public: true, title: 'Home lab', servers: [1], checks: [4] }])
    expect(await axe(container)).toHaveNoViolations()
  })

  test('the public page works without sign-in and says when it is off', async () => {
    const pub = page({ title: 'Home lab', overall: 'operational' })
    for (const e of [...pub.servers, ...pub.checks]) { delete e.id; delete e.public }
    server.use(sessionResponse(null), http.get(`${BASE}/status/public`, () => HttpResponse.json(pub)))
    const { container, unmount } = showApp('/public/status')
    expect(await screen.findByRole('heading', { level: 1, name: 'Home lab' })).toBeInTheDocument()
    expect(screen.getByText('All systems operational')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
    unmount()
    server.use(http.get(`${BASE}/status/public`, () => HttpResponse.json({ code: 'status_page_not_public', detail: 'x' }, { status: 404 })))
    showApp('/public/status')
    expect(await screen.findByText('This status page is not public.')).toBeInTheDocument()
  })
})
