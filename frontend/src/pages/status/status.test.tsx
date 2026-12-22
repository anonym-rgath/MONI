import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { StatusPage, StatusPageSettings } from '../../api/types'
import { allServers, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'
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
    await user.click(screen.getByRole('button', { name: 'Save status page' }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(sent).toEqual([{ public: true, title: 'Home lab', servers: [1], checks: [4], groups: [] }])
    expect(await axe(container)).toHaveNoViolations()
  })

  test('admins switch the page off and on again under Configuration', async () => {
    let stored: StatusPageSettings = { enabled: true, public: true, title: 'Home lab', servers: [1], checks: [], groups: [] }
    server.use(
      ...frame,
      http.get(`${BASE}/auth/session`, () => HttpResponse.json({ ...sessionAdmin, status_page: stored.enabled })),
      http.get(`${BASE}/status`, () => stored.enabled ? HttpResponse.json(page()) : problem(404, 'x', 'status_page_off')),
      http.get(`${BASE}/status-page`, () => HttpResponse.json(stored)),
      http.put(`${BASE}/status-page`, async ({ request }) => { stored = await request.json() as StatusPageSettings; return HttpResponse.json(stored) }),
    )
    const user = userEvent.setup()
    const { container } = showApp('/status')
    await screen.findByRole('region', { name: 'Servers' })
    expect(screen.getByRole('link', { name: 'Status page' })).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Status page switched on' }))
    expect(await screen.findByText('The status page is switched off.')).toBeInTheDocument()
    expect(stored).toEqual({ enabled: false, public: true, title: 'Home lab', servers: [1], checks: [], groups: [] })
    expect(screen.queryByRole('link', { name: 'Status page' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Servers' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Public page' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Status page switched on' })).toHaveFocus()
    expect(await axe(container)).toHaveNoViolations()

    await user.click(screen.getByRole('button', { name: 'Administration' }))
    await user.click(screen.getByRole('link', { name: 'Configuration' }))
    const box = await screen.findByRole('checkbox', { name: 'Status page switched on' })
    expect(box).not.toBeChecked()
    await user.click(box)
    expect(await screen.findByRole('link', { name: 'Status page' })).toBeInTheDocument()
    expect(stored).toMatchObject({ enabled: true, public: true, title: 'Home lab' })
  })

  test('viewers see that the page is off, without a switch', async () => {
    server.use(sessionResponse(sessionViewer), ...frame, http.get(`${BASE}/status`, () => problem(404, 'x', 'status_page_off')))
    showApp('/status') // the session still says on: the page was switched off a moment ago
    expect(await screen.findByText('The status page is switched off.')).toBeInTheDocument()
    expect(screen.queryByText('The status could not be loaded.')).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  test('groups show their members and how they combine', async () => {
    const group = { name: 'Home lab', mode: 'all' as const, state: 'down' as const, uptime_percent: 50, days: Array(30).fill(50),
      members: [{ kind: 'server' as const, id: 1, name: 'pi', state: 'up' as const }, { kind: 'check' as const, id: 4, name: 'Website', state: 'down' as const }] }
    server.use(sessionResponse(sessionViewer), ...frame, http.get(`${BASE}/status`, () => HttpResponse.json(page({ groups: [group] }))))
    showApp('/status')
    const groups = await screen.findByRole('region', { name: 'Services' })
    expect(within(groups).getByRole('rowheader', { name: /Home lab/ }).closest('tr')).toHaveTextContent('Home labAll of: pi, WebsiteDown50.00 %')
  })

  test('admins add a group with members', async () => {
    const sent: StatusPageSettings[] = []
    server.use(
      sessionResponse(sessionAdmin), ...frame,
      http.get(`${BASE}/status`, () => HttpResponse.json(page())),
      http.get(`${BASE}/status-page`, () => HttpResponse.json({ public: false, title: 'Status', servers: [1], checks: [], groups: [] })),
      http.put(`${BASE}/status-page`, async ({ request }) => {
        const body = await request.json() as StatusPageSettings
        sent.push(body)
        return HttpResponse.json(body)
      }),
    )
    const user = userEvent.setup()
    const { container } = showApp('/status')
    await user.click(await screen.findByRole('button', { name: 'Add group' }))
    await user.type(screen.getByRole('textbox', { name: 'Name of the group' }), ' Home lab ')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Combine' }), 'any')
    const members = screen.getByRole('group', { name: 'Members of Home lab' })
    await user.click(within(members).getByRole('checkbox', { name: 'pi' }))
    await user.click(within(members).getByRole('checkbox', { name: 'Website' }))
    await user.click(screen.getByRole('checkbox', { name: 'Show this group on the public page (members stay hidden)' }))
    await user.click(screen.getByRole('button', { name: 'Save status page' }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(sent[0]?.groups).toEqual([{ name: 'Home lab', mode: 'any', servers: [1], checks: [4], public: true }])
    expect(await axe(container)).toHaveNoViolations()
  })

  test('the public page shows a group without its members', async () => {
    const pub = page({ title: 'Home lab', overall: 'operational', servers: [], checks: [],
      groups: [{ name: 'Website', mode: 'any', state: 'up', uptime_percent: 100, days: Array(30).fill(100) }] })
    server.use(sessionResponse(null), http.get(`${BASE}/status/public`, () => HttpResponse.json(pub)))
    showApp('/public/status')
    const groups = await screen.findByRole('region', { name: 'Services' })
    expect(within(groups).getByRole('rowheader', { name: /Website/ })).toHaveTextContent('WebsiteOne part is enough')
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
