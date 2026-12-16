import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { MonthlyReport } from '../../api/types'
import { allServers, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, server, sessionResponse } from '../../test/server'
import { months } from './Reports'

const report = (month: string): MonthlyReport => ({
  month, timezone: 'UTC', from: `${month}-01T00:00:00Z`, to: `${month}-28T00:00:00Z`, availability_from: `${month}-10T00:00:00Z`,
  servers: [{ id: 1, name: 'pi', enabled: true, availability_percent: 99.5, minutes_counted: 100, minutes_with_data: 99, alerts: { critical: 2, warning: 3 } }],
  checks: [{ id: 4, name: 'Website', kind: 'http', server: 'pi', enabled: true, success_percent: null }],
})

describe('Reports', () => {
  test('months lists the last twelve, newest first', () => {
    const m = months(new Date(2027, 0, 15))
    expect(m).toHaveLength(12)
    expect(m[0]).toBe('2027-01')
    expect(m[1]).toBe('2026-12')
    expect(m[11]).toBe('2026-02')
  })

  test('the last complete month by default, another month on choice', async () => {
    const asked: URLSearchParams[] = []
    server.use(
      sessionResponse(sessionViewer),
      http.get(`${BASE}/servers`, () => HttpResponse.json(allServers)),
      http.get(`${BASE}/alerts`, () => HttpResponse.json([])),
      http.get(`${BASE}/checks`, () => HttpResponse.json([])),
      http.get(`${BASE}/reports/monthly`, ({ request }) => {
        const q = new URL(request.url).searchParams
        asked.push(q)
        return HttpResponse.json(report(q.get('month')!))
      }),
    )
    const user = userEvent.setup()
    const { container } = showApp('/reports')
    const servers = await screen.findByRole('region', { name: 'Servers' })
    expect(within(servers).getByRole('rowheader', { name: 'pi' }).closest('tr')).toHaveTextContent('pi99.50 %23')
    expect(within(screen.getByRole('region', { name: 'Service checks' })).getByRole('rowheader', { name: 'Website' }).closest('tr')).toHaveTextContent('Websitepi–')
    expect(screen.getByText(/availability is counted from/)).toBeInTheDocument()
    expect(asked[0]!.get('month')).toBe(months()[1])
    expect(asked[0]!.get('tz')).toBeTruthy()
    expect(await axe(container)).toHaveNoViolations()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Month' }), months()[0]!)
    await screen.findByRole('region', { name: 'Servers' })
    expect(asked.at(-1)!.get('month')).toBe(months()[0])
  })
})
