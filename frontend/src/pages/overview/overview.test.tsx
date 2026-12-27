import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Alert, Server } from '../../api/types'
import { alertSau, allServers, serverOne, ruleFileSystem, serverPi, serverVps, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { mockMatchMedia } from '../../test/matchMedia'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'
import { formatValue } from '../../strings/metrics'
import { urgency, sortRows } from './urgency'

const data = (servers: Server[] = allServers, alerts: Alert[] = [alertSau]) => {
  server.use(
    http.get(`${BASE}/servers`, () => HttpResponse.json(servers)),
    http.get(`${BASE}/alerts`, () => HttpResponse.json(alerts)),
    http.get(`${BASE}/alert-rules`, () => HttpResponse.json([ruleFileSystem])),
    http.get(`${BASE}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: HISTORY }] })),
  )
}
const HISTORY = [10, 20, 30].map((v, i) => [new Date(Date.now() - (3 - i) * 60_000).toISOString(), v])
// Shows every optional column of the server table (by default only name, status, CPU, RAM and storage).
const allColumns = () => localStorage.setItem('moni.columns.servers', JSON.stringify(['status', 'cpu', 'ram', 'storage', 'temperature', 'containers', 'lastSeen']))
// table row of a server via the name link
const rowOf = async (name: string) => (await within(screen.getByRole('main')).findByRole('link', { name: new RegExp(`^${name} `) })).closest('tr')!
const card = (label: string) => screen.getByText(label, { selector: '[data-stat-label]' }).closest<HTMLElement>('[data-stat]')!
const show = async (s = sessionAdmin) => {
  server.use(sessionResponse(s))
  const r = showApp('/')
  await screen.findByRole('heading', { level: 1, name: 'Overview' })
  return r
}

describe('Urgency', () => {
  test('Sorting by urgency', () => {
    expect(sortRows([...allServers].reverse(), [alertSau]).map((s) => s.name)).toEqual(['vps-backup', 'sau-index', 'pi', 'nas'])
  })

  test('order: error < critical < warning < OK < muted < disabled', () => {
    const critical: Alert = { ...alertSau, severity: 'critical' }
    const error = { ...serverPi, status: 'error' as const }
    const muted = { ...serverPi, muted_until: new Date(Date.now() + 60_000).toISOString() }
    const off = { ...serverPi, enabled: false }
    const value = [urgency(error, []), urgency(serverPi, [critical, alertSau].map((a) => ({ ...a, server: { id: serverPi.id, name: 'pi' } }))),
      urgency(serverPi, [{ ...alertSau, server: { id: serverPi.id, name: 'pi' } }]), urgency(serverPi, []), urgency(muted, []), urgency(off, [])]
    expect(value).toEqual([...value].sort((a, b) => a - b))
    expect(new Set(value).size).toBe(6)
  })

  test('a pending alert does not count', () => {
    expect(urgency(serverPi, [{ ...alertSau, server: { id: serverPi.id, name: 'pi' }, state: 'pending' }])).toBe(urgency(serverPi, []))
  })
})

const rule = (id: number, metric: string, extra = {}) => ({ ...ruleFileSystem, id, name: `Rule ${id}`, metric, ...extra })
const alert = (id: number, extra: Partial<Alert>): Alert => ({ ...alertSau, rule: { id, name: `Rule ${id}` }, ...extra })
const WITH_RULES = (rules: unknown[]) => server.use(http.get(`${BASE}/alert-rules`, () => HttpResponse.json(rules)))

describe('Alert rows in plain text', () => {
  const showRow = async (a: Alert, rules: unknown[], s: Server = serverPi) => {
    data([{ ...s, id: a.server.id }], [a])
    WITH_RULES(rules)
    await show()
    const li = (await within(await screen.findByRole('main')).findAllByRole('listitem')).find((x) => !x.hasAttribute('data-stat') && (x.textContent?.includes('Critical') || x.textContent?.includes('Warning')))!
    // rules load after the servers; wait briefly until the row is final
    await waitFor(() => expect(li.textContent).toMatch(/Rule \d|unreachable|stopped|health check/))
    return li
  }

  test('server-up alert of an unknown server reads "unreachable", never "0 (threshold 1)"', async () => {
    const li = await showRow(alert(2, { severity: 'critical', value: 0, labels: {}, server: { id: 10, name: 'pi' } }),
      [rule(2, 'moni_server_up', { warning: null, critical: 1, op: '<' })], { ...serverPi, status: 'unknown' })
    expect(li).toHaveTextContent('Server: unreachable (rule Rule 2)')
    expect(li).not.toHaveTextContent('threshold')
  })

  test('container alert with label name names the container and the state', async () => {
    const li = await showRow(alert(3, { severity: 'critical', value: 0, labels: { name: 'photoprism' } }), [rule(3, 'moni_container_up')])
    expect(li).toHaveTextContent('Container photoprism: stopped')
  })

  test('bytes are shown with a unit', async () => {
    const li = await showRow(alert(4, { value: 2147483648, labels: {} }), [rule(4, 'moni_host_memory_used_bytes', { warning: 1073741824 })])
    expect(li).toHaveTextContent('Rule 4: 2.0 GB (threshold 1.0 GB)')
  })

  test('value null and a missing rule stay readable', async () => {
    const li = await showRow(alert(5, { value: null, labels: {} }), [])
    expect(li).toHaveTextContent('Rule 5: no data')
    expect(li).not.toHaveTextContent(/NaN|null|threshold/)
  })

  test('a muted server with a firing alert stays in the list and shows the mute', async () => {
    allColumns()
    const muted = { ...serverPi, id: 11, name: 'sau-index', muted_until: new Date(Date.now() + 3600_000).toISOString() }
    data([muted], [alertSau])
    await show()
    const tr = await rowOf('sau-index')
    const row = screen.getAllByRole('listitem').find((x) => x.textContent?.includes('threshold'))
    expect(row).toHaveTextContent(/muted until /)
    expect(tr).toHaveTextContent(/muted until /)
    expect(tr).not.toHaveTextContent(/\d+ s ago/)
  })

  test('1 failed poll is singular', async () => {
    data([{ ...serverVps, failures: 1 }], [])
    await show()
    expect(await screen.findByText('is unreachable (1 poll failed in a row)')).toBeInTheDocument()
  })

  test('row links the name with the kind and names the status', async () => {
    data()
    await show()
    const link = await within(screen.getByRole('main')).findByRole('link', { name: /Manager · local/ })
    expect(link).toHaveAttribute('href', '/server/10')
    expect(link).toHaveTextContent('pi')
    expect(within(await rowOf('vps-backup')).getByRole('link')).toHaveAttribute('href', '/server/13')
    expect(within(await rowOf('vps-backup')).getByText('Unreachable')).toBeInTheDocument()
  })
})

describe('Overview', () => {
  test('table sorted by urgency', async () => {
    data()
    await show()
    await rowOf('pi')
    const names = within(screen.getByRole('table')).getAllByRole('link').map((l) => l.textContent)
    expect(names).toEqual(['vps-backup Agent · token', 'sau-index Agent · mTLS', 'pi Manager · local', 'nas Agent · mTLS'])
  })

  test('a row without summary shows "no data" instead of NaN', async () => {
    allColumns()
    data()
    await show()
    const tr = await rowOf('vps-backup')
    expect(within(tr).getAllByText('no data')).toHaveLength(5) // CPU, RAM, storage, temperature, containers
    expect(tr).not.toHaveTextContent('NaN')
    expect(tr).toHaveTextContent('Unreachable')
    expect(tr).toHaveTextContent('Agent · token')
    expect(tr).toHaveTextContent('12 min ago')
  })

  test('the location is text for screen readers too, not only a title', async () => {
    data()
    await show()
    const sau = await rowOf('sau-index')
    expect(within(sau).getByText('on /var')).toHaveClass('sr-only')
    expect(sau).toHaveTextContent('81 % Warning on /var')
  })

  test('row shows the number, with a word for a warning, plus location, containers and mute', async () => {
    allColumns()
    data()
    await show()
    const sau = await rowOf('sau-index')
    expect(within(sau).getByText('72 %')).toBeInTheDocument()
    expect(within(sau).getByText('81 % Warning')).toHaveAttribute('title', '/var')
    expect(sau).toHaveTextContent('9/9')
    const nas = await rowOf('nas')
    expect(nas).toHaveTextContent('Muted')
    expect(nas).toHaveTextContent('5/6')
    expect(nas).toHaveTextContent(/muted until /)
  })

  test('the Problems filter shows only servers that need attention', async () => {
    const user = userEvent.setup()
    data()
    await show()
    await rowOf('pi')
    const all = screen.getByRole('button', { name: 'All 4' })
    const problems = screen.getByRole('button', { name: 'Problems 2' })
    expect(all).toHaveAttribute('aria-pressed', 'true')
    await user.click(problems)
    expect(problems).toHaveAttribute('aria-pressed', 'true')
    expect(all).toHaveAttribute('aria-pressed', 'false')
    expect(within(screen.getByRole('table')).getAllByRole('link').map((l) => l.textContent)).toEqual(['vps-backup Agent · token', 'sau-index Agent · mTLS'])
  })

  test.each([
    ['all quiet', []],
    ['all quiet', [{ ...alertSau, state: 'pending' as const }]],
    ['none critical', [alertSau]],
    ['1 of them critical', [alertSau, { ...alertSau, key: 'second', severity: 'critical' as const }]],
  ])('open alerts: "%s" below the number', async (text, alerts) => {
    data(allServers, alerts)
    await show()
    await rowOf('pi')
    expect(within(card('Open alerts')).getByText(text)).toBeInTheDocument()
  })

  test('metrics count servers, open alerts and containers', async () => {
    data()
    await show()
    await rowOf('pi')
    expect(within(card('Servers')).getByText('4')).toBeInTheDocument()
    expect(card('Servers')).toHaveTextContent('2 need attention')
    expect(within(card('Open alerts')).getByText('1')).toBeInTheDocument()
    expect(within(card('Containers')).getByText('28/29')).toBeInTheDocument()
  })

  test('metrics: all reachable, containers without data', async () => {
    data([{ ...serverPi, summary: null }], [])
    await show()
    await rowOf('pi')
    expect(card('Servers')).toHaveTextContent('all reachable')
    expect(within(card('Containers')).getByText('no data')).toBeInTheDocument()
    expect(card('Containers')).not.toHaveTextContent('NaN')
  })

  test('the chart shows one line per server in the legend, the time range affects the subtitle', async () => {
    const user = userEvent.setup()
    data()
    await show()
    expect(await screen.findByRole('heading', { level: 2, name: 'CPU usage' })).toBeInTheDocument()
    expect(screen.getByText('all servers, 24 hours')).toBeInTheDocument()
    const legend = await screen.findByRole('list', { name: 'Legend' })
    await waitFor(() => expect(within(legend).getAllByRole('listitem')).toHaveLength(4))
    await user.click(screen.getByRole('button', { name: '7 days' }))
    expect(screen.getByText('all servers, 7 days')).toBeInTheDocument()
  })

  test('the load chart switches between CPU and RAM', async () => {
    const user = userEvent.setup()
    const metrics: (string | null)[] = []
    data()
    server.use(http.get(`${BASE}/servers/:id/history`, ({ request }) => {
      metrics.push(new URL(request.url).searchParams.get('metric'))
      return HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: HISTORY }] })
    }))
    await show()
    const group = await screen.findByRole('group', { name: 'Metric' })
    expect(within(group).getByRole('button', { name: 'CPU' })).toHaveAttribute('aria-pressed', 'true')
    expect(metrics).not.toContain('moni_host_memory_usage_percent')
    await user.click(within(group).getByRole('button', { name: 'RAM' }))
    expect(within(group).getByRole('button', { name: 'RAM' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('heading', { level: 2, name: 'RAM usage' })).toBeInTheDocument()
    await waitFor(() => expect(metrics).toContain('moni_host_memory_usage_percent'))
  })

  test('the switch has CPU, RAM, storage and network', async () => {
    const user = userEvent.setup()
    const metrics = new Set<string | null>()
    data()
    server.use(http.get(`${BASE}/servers/:id/history`, ({ request }) => {
      metrics.add(new URL(request.url).searchParams.get('metric'))
      return HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: HISTORY }] })
    }))
    await show()
    const group = await screen.findByRole('group', { name: 'Metric' })
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['CPU', 'RAM', 'Storage', 'Network'])
    await user.click(within(group).getByRole('button', { name: 'Network' }))
    expect(await screen.findByRole('heading', { level: 2, name: 'Network throughput' })).toBeInTheDocument()
    const legend = await screen.findByRole('list', { name: 'Legend' })
    await waitFor(() => expect(within(legend).getAllByRole('listitem')[0]).toHaveTextContent(/\/s$/))
    expect(metrics).toContain('moni_network_receive_bytes')
    expect(metrics).toContain('moni_network_transmit_bytes')
  })

  test('the network metric sums all servers, no values means no data', async () => {
    const byMethod = (n: number | undefined) => (s: Server): Server => ({ ...s, summary: { ...s.summary!, network_bytes_per_second: n } })
    data([byMethod(1000)(serverOne), byMethod(500)(serverPi)], [])
    const { unmount } = await show()
    await rowOf('pi')
    expect(within(card('Network')).getByText(`${formatValue('moni_network_receive_bytes', 1500)}/s`)).toBeInTheDocument()
    unmount()
    data([byMethod(undefined)(serverPi)], [])
    await show()
    await rowOf('pi')
    expect(within(card('Network')).getByText('no data')).toBeInTheDocument()
  })

  test('the legend shows the current value per server', async () => {
    data()
    await show()
    const legend = await screen.findByRole('list', { name: 'Legend' })
    await waitFor(() => expect(within(legend).getAllByRole('listitem')).toHaveLength(4))
    for (const li of within(legend).getAllByRole('listitem')) expect(li).toHaveTextContent(/30 %$/) // last point from HISTORY
  })

  test('the table shows RAM as a bar with a number', async () => {
    data()
    await show()
    const fillLevel = (cell: HTMLElement) => cell.closest('td')!.querySelector<HTMLElement>('[aria-hidden="true"] > span')!
    const pi = await rowOf('pi')
    const ram = within(pi).getByText('61 %')
    expect(fillLevel(ram)).toHaveClass('bg-ok')
    expect(fillLevel(ram).style.width).toBe('61%')
    const memory = within(await rowOf('sau-index')).getByText('81 % Warning')
    expect(fillLevel(memory)).toHaveClass('bg-warn')
  })

  test('sparkline in the CPU cell only with history points', async () => {
    data()
    await show()
    const cpu = within(await rowOf('pi')).getByText('23 %').closest('td')!
    await waitFor(() => expect(cpu.querySelector('svg[aria-hidden="true"] path')).not.toBeNull())
    expect(cpu.querySelector('path')!.getAttribute('d')).not.toContain('NaN')
  })

  test('the sparkline places points by time, gaps keep their width', async () => {
    data()
    const t0 = Date.now() - 61 * 60_000
    const points = [0, 1, 61].map((min) => [new Date(t0 + min * 60_000).toISOString(), 50])
    server.use(http.get(`${BASE}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points }] })))
    await show()
    const cpu = within(await rowOf('pi')).getByText('23 %').closest('td')!
    await waitFor(() => expect(cpu.querySelector('svg[aria-hidden="true"] path')).not.toBeNull())
    const xs = cpu.querySelector('path')!.getAttribute('d')!.match(/[ML][\d.]+/g)!.map((m) => Number(m.slice(1)))
    expect(xs).toEqual([0, 1.6, 96]) // 1 of 61 minutes, not half
  })

  test('the sparkline is missing without history points', async () => {
    data()
    server.use(http.get(`${BASE}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [] })))
    await show()
    expect(await screen.findByText('No data for this time range.')).toBeInTheDocument()
    expect(within(await rowOf('pi')).getByText('23 %').closest('td')!.querySelector('svg')).toBeNull()
  })

  test('the chart shows at most 8 servers and names the rest', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...serverOne, id: 100 + i, name: `s${i}` }))
    data(many, [])
    await show()
    const legend = await screen.findByRole('list', { name: 'Legend' })
    await waitFor(() => expect(within(legend).getAllByRole('listitem')).toHaveLength(8))
    expect(screen.getByText('+ 2 more')).toBeInTheDocument()
  })

  test('temperature: warning from 65, critical from 75, no value means no data', async () => {
    allColumns()
    const byMethod = (c: number | null) => ({ ...serverPi, summary: { ...serverPi.summary!, temperature_max_c: c } })
    data([byMethod(70)], [])
    const { unmount } = await show()
    expect(await screen.findByText('70 °C Warning')).toBeInTheDocument()
    unmount()
    data([byMethod(80)], [])
    const r2 = await show()
    expect(await screen.findByText('80 °C critical')).toBeInTheDocument()
    r2.unmount()
    data([byMethod(null)], [])
    await show()
    expect(within(await rowOf('pi')).getAllByText('no data')).toHaveLength(1)
  })

  test('thresholds: CPU critical from 85', async () => {
    data([{ ...serverPi, summary: { ...serverPi.summary!, cpu_percent: 85 } }], [])
    await show()
    expect(await screen.findByText('85 % critical')).toBeInTheDocument()
  })

  test('attention names rule, value and threshold; the others are counted', async () => {
    data()
    await show()
    const section = (await screen.findByRole('heading', { level: 2, name: '2 servers need attention' })).closest('section')!
    const rows = within(section).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Critical')
    expect(within(rows[0]!).getByRole('link', { name: 'vps-backup' })).toHaveAttribute('href', '/server/13')
    expect(rows[0]).toHaveTextContent('is unreachable (3 polls failed in a row)')
    expect(rows[1]).toHaveTextContent('Warning')
    expect(within(rows[1]!).getByRole('link', { name: 'sau-index' })).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent('File system full (Mount point /var): 81 % (threshold 75 %)')
    expect(rows[1]).toHaveTextContent('for 2 h')
    expect(section).toHaveTextContent('The other 2 are running normally, 1 of them muted.')
  })

  test('without problems it reads "All servers are running normally."', async () => {
    data([serverPi], [])
    await show()
    expect(await screen.findByText('All servers are running normally.')).toBeInTheDocument()
  })

  test('the header shows count and age; an admin sees "Pair server"', async () => {
    data()
    await show()
    expect(await screen.findByText(/^4 servers · updated \d+ s ago$/)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Pair server' })).toHaveAttribute('href', '/admin/servers?pair=1')
  })

  test('a viewer sees no "Pair server" button', async () => {
    data()
    await show(sessionViewer)
    await rowOf('pi')
    expect(screen.queryByRole('link', { name: 'Pair server' })).not.toBeInTheDocument()
  })

  test('empty: an admin gets the next step, a viewer only the sentence', async () => {
    data([], [])
    const { unmount } = await show()
    expect(await screen.findByText('No servers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'CPU usage' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: 'Pair server' })).toHaveLength(2) // header and empty state
    unmount()
    await show(sessionViewer)
    expect(await screen.findByText('No servers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Pair server' })).not.toBeInTheDocument()
  })

  test('loading shows a skeleton with aria-busy', async () => {
    server.use(http.get(`${BASE}/servers`, () => new Promise(() => {})))
    await show()
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
  })

  test('an error without old data shows only the notice', async () => {
    server.use(http.get(`${BASE}/servers`, () => problem(500, 'kaputt')))
    await show()
    expect(await screen.findByRole('alert')).toHaveTextContent('Manager unreachable, retrying in 15 s')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('a manager error shows the notice and keeps the last data', async () => {
    data()
    await show()
    await rowOf('pi')
    server.use(http.get(`${BASE}/servers`, () => problem(502, 'gone')))
    act(() => { window.dispatchEvent(new Event('visibilitychange')) }) // returning to the tab triggers the fetch
    expect(await screen.findByRole('alert')).toHaveTextContent('Manager unreachable, retrying in 15 s')
    expect(await rowOf('pi')).toBeInTheDocument()
  })

  test('the alert counter in the frame counts open firing alerts', async () => {
    data(allServers, [alertSau, { ...alertSau, state: 'pending' }])
    await show()
    await waitFor(() => expect(screen.getByRole('link', { name: 'Alerts 1 open' })).toBeInTheDocument())
  })

  test.each([[true, 'light'], [false, 'dark']])('without axe violations (%s)', async (light) => {
    mockMatchMedia({ light })
    data()
    const { container } = await show()
    await rowOf('pi')
    await screen.findByRole('list', { name: 'Legend' })
    expect(await axe(container)).toHaveNoViolations()
  })

  test('page title and H1 are focusable', async () => {
    data()
    await show()
    expect(document.title).toBe('Overview – moni')
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
  })
})

describe('Server table columns', () => {
  const headers = () => within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent)

  test('shows five default columns; the picker adds one and remembers it', async () => {
    data()
    await show()
    await rowOf('pi')
    expect(headers()).toEqual(['Name', 'Status', 'CPU', 'RAM', 'Storage'])
    await userEvent.click(screen.getByRole('button', { name: /Columns/ }))
    expect(screen.getByRole('checkbox', { name: 'Name' })).toBeDisabled()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Temperature' }))
    expect(headers()).toEqual(['Name', 'Status', 'CPU', 'RAM', 'Storage', 'Temperature'])
    expect(JSON.parse(localStorage.getItem('moni.columns.servers')!)).toContain('temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }))
    expect(headers()).toEqual(['Name', 'Status', 'CPU', 'RAM', 'Storage'])
    expect(localStorage.getItem('moni.columns.servers')).toBeNull()
  })

  test('Escape closes the picker and returns focus to its button', async () => {
    data()
    await show()
    await rowOf('pi')
    const button = screen.getByRole('button', { name: /Columns/ })
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{Escape}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  test.each(['["gone","also-gone"]', '{not json', '"cpu"'])('stored value %s falls back to the defaults', async (stored) => {
    localStorage.setItem('moni.columns.servers', stored)
    data()
    await show()
    await rowOf('pi')
    expect(headers()).toEqual(['Name', 'Status', 'CPU', 'RAM', 'Storage'])
  })

  test('a stored choice keeps table order and always includes Name', async () => {
    localStorage.setItem('moni.columns.servers', '["lastSeen","cpu"]')
    data()
    await show()
    await rowOf('pi')
    expect(headers()).toEqual(['Name', 'CPU', 'Last seen'])
  })
})

describe('Fullest file system', () => {
  test('names the fullest mount across all servers with value and limits', async () => {
    data()
    await show()
    const section = await screen.findByRole('region', { name: 'Fullest file system' })
    const fullest = [...allServers].sort((a, b) => (b.summary?.filesystem_max?.percent ?? -1) - (a.summary?.filesystem_max?.percent ?? -1))[0]!
    expect(section).toHaveTextContent(`${fullest.name} · ${fullest.summary!.filesystem_max!.mountpoint}`)
    expect(section).toHaveTextContent('Warning from 75 %, critical from 85 %')
  })

  test('is left out when no server reports a file system', async () => {
    data([{ ...serverPi, summary: null }], [])
    await show()
    await rowOf('pi')
    expect(screen.queryByRole('region', { name: 'Fullest file system' })).not.toBeInTheDocument()
  })
})
