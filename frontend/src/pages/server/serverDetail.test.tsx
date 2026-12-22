import { formatValue } from '../../strings/metrics'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test, vi } from 'vitest'
import type { Alert, Availability, Forecast, Rule, Server, Snapshot, HistoryEntry, HistoryPoint } from '../../api/types'
import { alertSau, ruleCpu, serverOne, serverSau, sessionAdmin, sessionViewer, snapshotSau } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'
import { InfoBox } from './chartParts'
import { tomorrowEight } from './MuteDialog'
import { rate } from './historyData'

// Counts how often a chart renders (real chart, only wrapped).
const renders = vi.hoisted(() => ({ n: 0 }))
vi.mock('./Chart', async (original) => {
  const m = await original<typeof import('./Chart')>()
  return { ...m, Chart: (p: Parameters<typeof m.Chart>[0]) => { renders.n++; return m.Chart(p) } }
})

const points = (...values: number[]): HistoryPoint[] => values.map((w, i) => [new Date(Date.UTC(2026, 10, 11, 9, i)).toISOString(), w])

interface Data { error?: (metric: string) => boolean; server?: Server; snapshot?: Snapshot | null; rules?: Rule[]; alerts?: Alert[]; history?: (metric: string, label: string | null) => HistoryPoint[]; seriesList?: (metric: string) => { labels: Record<string, string>; points: HistoryPoint[] }[] | undefined; historyEntries?: HistoryEntry[]; historyPage?: (before: string | null) => { entries: HistoryEntry[]; next_before: number | null }; availability?: Availability; forecast?: Forecast }
const requests: URL[] = []

function data(d: Data = {}) {
  requests.length = 0
  const s = d.server ?? serverSau
  server.use(
    http.get(`${BASE}/servers/${s.id}`, () => HttpResponse.json(s)),
    http.get(`${BASE}/servers/${s.id}/snapshot`, () => (d.snapshot === null ? problem(404, 'No snapshot yet') : HttpResponse.json(d.snapshot ?? snapshotSau))),
    http.get(`${BASE}/alert-rules`, () => HttpResponse.json(d.rules ?? [ruleCpu])),
    http.get(`${BASE}/alerts`, () => HttpResponse.json(d.alerts ?? [])),
    http.get(`${BASE}/servers/${s.id}/availability`, () => HttpResponse.json(d.availability ?? { from: '2026-10-12T09:00:00Z', to: '2026-11-11T09:00:00Z', since: '2026-10-12T09:00:00Z', bucket_seconds: 900, minutes_per_bucket: [] })),
    http.get(`${BASE}/servers/${s.id}/forecast`, () => HttpResponse.json(d.forecast ?? { days: 14, filesystems: [] })),
    http.get(`${BASE}/alerts/history`, ({ request }) => HttpResponse.json(d.historyPage ? d.historyPage(new URL(request.url).searchParams.get('before')) : { entries: d.historyEntries ?? [], next_before: null })),
    http.get(`${BASE}/servers/${s.id}/history`, ({ request }) => {
      const u = new URL(request.url)
      requests.push(u)
      if (d.error?.(u.searchParams.get('metric')!)) return problem(500, 'History broken')
      const own = d.seriesList?.(u.searchParams.get('metric')!)
      if (own) return HttpResponse.json({ resolution: 'raw', series: own })
      const pts = d.history ? d.history(u.searchParams.get('metric')!, u.searchParams.get('label')) : points(20, 60, 100)
      return HttpResponse.json({ resolution: 'raw', series: pts.length ? [{ labels: {}, points: pts }] : [] })
    }),
  )
  return s
}

const show = async (d: Data = {}, session = sessionAdmin, tab = '') => {
  const s = data(d)
  server.use(sessionResponse(session))
  const r = showApp(`/server/${s.id}${tab}`)
  await screen.findByRole('heading', { level: 1, name: new RegExp(`^${s.name}`) }) // the title carries the status badge
  return r
}

describe('rate', () => {
  test('cumulative bytes yield bytes/s, a counter reset yields no negative rate', () => {
    expect(rate([[0, 100], [10, 300], [20, 50]])).toEqual([{ ts: 10, bytes_je_s: 20 }, { ts: 20, bytes_je_s: 5 }])
  })
})

describe('History', () => {
  test('changing the time range loads history with from/to and sets aria-pressed', async () => {
    const user = userEvent.setup()
    await show()
    const button = (n: string) => screen.getByRole('button', { name: n })
    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(button('24 h')).toHaveAttribute('aria-pressed', 'true')
    requests.length = 0
    await user.click(button('7 days'))
    expect(button('7 days')).toHaveAttribute('aria-pressed', 'true')
    expect(button('24 h')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('heading', { level: 2, name: 'History of the last 7 days' })).toBeInTheDocument()
    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    const u = requests[0]!
    expect(u.searchParams.get('resolution')).toBe('auto')
    const [from, bis] = [u.searchParams.get('from')!, u.searchParams.get('to')!]
    expect(from).toMatch(/Z$/)
    expect(bis).toMatch(/Z$/)
    expect((Date.parse(bis) - Date.parse(from)) / 86_400_000).toBeCloseTo(7, 3)
  })

  test('the chart summary names average, peak and threshold', async () => {
    await show()
    const text = 'avg 60 %, peak 100 %; Warning threshold 75 %, exceeded'
    const figure = (await screen.findByText(text)).closest('figure')!
    expect(within(figure).getByRole('img')).toHaveAttribute('aria-label', expect.stringContaining(text))
    expect(within(figure).getByRole('heading', { level: 3, name: 'CPU' })).toBeInTheDocument()
  })

  test('without a rule no threshold; without data the notice', async () => {
    await show({ rules: [], history: (m) => (m === 'moni_host_cpu_usage_percent' ? points(10, 30) : []) })
    expect(await screen.findByText('avg 20 %, peak 30 %')).toBeInTheDocument()
    expect((await screen.findAllByText('No data for this time range.')).length).toBe(2) // RAM, network
    expect(screen.queryByRole('heading', { level: 3, name: 'Temperature' })).not.toBeInTheDocument() // without a sensor no empty tile
  })

  test('the network chart uses the interface with the most received bytes, never lo; sent is a second series', async () => {
    await show()
    await waitFor(() => expect(requests.some((u) => u.searchParams.get('metric') === 'moni_network_receive_bytes' && u.searchParams.get('label') === 'interface:eth0')).toBe(true))
    expect(requests.some((u) => u.searchParams.get('label') === 'interface:lo')).toBe(false)
    expect(requests.some((u) => u.searchParams.get('metric') === 'moni_network_transmit_bytes' && u.searchParams.get('label') === 'interface:eth0')).toBe(true)
  })
})

describe('Chart details', () => {
  test('peak comes from the maximum, avg from the mean', async () => {
    const tiers: HistoryPoint[] = [
      [new Date(Date.UTC(2026, 10, 11, 9, 0)).toISOString(), 10, 40, 70],
      [new Date(Date.UTC(2026, 10, 11, 9, 1)).toISOString(), 20, 60, 90],
    ]
    await show({ rules: [], history: (m) => (m === 'moni_host_cpu_usage_percent' ? tiers : []) })
    expect(await screen.findByText('avg 50 %, peak 90 %')).toBeInTheDocument()
  })

  test('the summary stays when one series fails', async () => {
    await show({ error: (m) => m === 'moni_network_transmit_bytes' })
    const figure = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    expect(await within(figure).findByRole('alert')).toHaveTextContent('History broken')
    expect(figure.textContent).toMatch(/received: avg/)
  })

  test('shows the current value large in the card header', async () => {
    await show({ rules: [], history: (m) => (m === 'moni_host_cpu_usage_percent' ? points(10, 23) : []) })
    const figure = (await screen.findByRole('heading', { level: 3, name: 'CPU' })).closest('figure')!
    expect(await within(figure).findByText('23 %')).toBeInTheDocument()
    expect(within(figure).getByText('avg 16.5 %, peak 23 %')).toBeInTheDocument()
  })

  test('with several series the name of the first series stands next to the large value', async () => {
    await show()
    const figure = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    expect(await within(figure).findByText('received', { selector: 'p > span' })).toBeInTheDocument()
    const cpu = screen.getByRole('heading', { level: 3, name: 'CPU' }).closest('figure')!
    expect(cpu.querySelector('p > span')).toBeNull()
  })

  test('without data the card header reads "no data", never NaN', async () => {
    await show({ rules: [], history: () => [] })
    const figure = (await screen.findByRole('heading', { level: 3, name: 'CPU' })).closest('figure')!
    await waitFor(() => expect(figure.textContent).toMatch(/no data/i))
    expect(figure.textContent).not.toMatch(/NaN/)
  })

  test('the legend shows the dash pattern of the second series', async () => {
    await show()
    const figure = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    const entries = await within(figure).findAllByRole('listitem')
    expect(entries.map((e) => e.textContent)).toEqual(['received', 'sent'])
    expect(entries.map((e) => e.querySelector('line')!.getAttribute('stroke-dasharray'))).toEqual([null, '6 4'])
  })
})

describe('InfoBox', () => {
  test('shows the time, per series marker, name and value; gaps are dropped', () => {
    const payload = [{ dataKey: 'l0', name: 'received', value: 5 }, { dataKey: 'l1', name: 'sent', value: 7 }, { dataKey: 'l2', name: 'Gap', value: undefined }]
    const { container } = render(<InfoBox active label={new Date(2026, 10, 11, 9, 5).getTime()} payload={payload as never} format={(w, i) => `${w} B/s #${i}`} />)
    const rows = [...container.querySelectorAll('p')].map((p) => p.textContent)
    expect(rows).toEqual(['11/11/26, 9:05 AM', 'received5 B/s #0', 'sent7 B/s #1'])
    expect([...container.querySelectorAll('line')].map((l) => l.getAttribute('stroke-dasharray'))).toEqual([null, '6 4'])
    expect(container.textContent).not.toMatch(/NaN/)
  })
})

describe('Threshold line (P6-R10)', () => {
  const rule = (extra: Partial<Rule>): Rule => ({ ...ruleCpu, ...extra })
  const overviewSummary = () => screen.findByText(/^avg 60 %/)

  test('a label_filter that does not match the series skips the rule', async () => {
    await show({ rules: [rule({ label_filter: { mountpoint: '/' } })] })
    expect((await overviewSummary()).textContent).toBe('avg 60 %, peak 100 %')
  })

  test('only func "value": increase rules yield no line', async () => {
    await show({ rules: [rule({ func: 'increase', window_seconds: 60 })] })
    expect((await overviewSummary()).textContent).toBe('avg 60 %, peak 100 %')
  })

  test('without a warning threshold the line reads "Critical threshold"', async () => {
    await show({ rules: [rule({ warning: null, critical: 90 })] })
    expect((await overviewSummary()).textContent).toBe('avg 60 %, peak 100 %; Critical threshold 90 %, exceeded')
  })
})

describe('tomorrowEight', () => {
  const localTime = (h: number, m: number) => new Date(2026, 10, 11, h, m).getTime()
  test.each([
    ['just after midnight: today 08:00', localTime(0, 30), new Date(2026, 10, 11, 8).getTime()],
    ['07:59: heute 08:00', localTime(7, 59), new Date(2026, 10, 11, 8).getTime()],
    ['genau 08:00: morgen 08:00', localTime(8, 0), new Date(2026, 10, 12, 8).getTime()],
    ['23:59: morgen 08:00', localTime(23, 59), new Date(2026, 10, 12, 8).getTime()],
  ])('%s', (_n, now, expected) => { expect(tomorrowEight(now)).toBe(expected) })
})

describe('invalid id', () => {
  test('shows "Server not found" without a request to /servers/…', async () => {
    const urls: string[] = []
    const remember = ({ request }: { request: Request }) => { urls.push(new URL(request.url).pathname) }
    server.events.on('request:start', remember)
    server.use(sessionResponse(sessionAdmin))
    showApp('/server/abc')
    expect(await screen.findByText('Server not found.')).toBeInTheDocument()
    server.events.removeListener('request:start', remember)
    expect(urls.filter((u) => u.includes('/servers/'))).toEqual([])
  })
})

describe('Server detail', () => {
  test('header with breadcrumbs, status, most urgent problem and metadata', async () => {
    await show({ server: { ...serverSau, cert_not_after: '2027-02-08T00:00:00Z' }, alerts: [alertSau], rules: [{ ...ruleCpu, id: 1, metric: 'moni_filesystem_usage_percent', name: 'File system full' }] })
    expect(screen.getByRole('navigation', { name: 'Breadcrumbs' })).toHaveTextContent('Overview/sau-index')
    expect(screen.getByText('sau-index', { selector: '[aria-current="page"]' })).toBeInTheDocument()
    expect(await screen.findByText(/File system full \(Mount point \/var\)/)).toBeInTheDocument()
    expect(screen.getByText('Warning')).toBeInTheDocument()
    expect(screen.getByText(/Agent 2\.0\.0/)).toBeInTheDocument()
    expect(screen.getByText(/certificate valid until/)).toBeInTheDocument()
  })

  test('the one-second tick updates the age label without re-rendering the charts', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await show()
      await screen.findAllByText('avg 60 %, peak 100 %; Warning threshold 75 %, exceeded')
      const age = () => screen.getByText(/last seen .* ago/).textContent
      const previous = age()
      const n = renders.n
      for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(1000))
      expect(age()).not.toBe(previous)
      expect(renders.n).toBe(n)
    } finally {
      vi.useRealTimers()
    }
  })

  test('a manager error with existing data shows the overview notice and keeps the page', async () => {
    await show()
    const s = serverSau
    expect(screen.queryByText('Manager unreachable, retrying in 15 s')).not.toBeInTheDocument()
    server.use(http.get(`${BASE}/servers/${s.id}`, () => problem(502, 'gone')))
    act(() => { window.dispatchEvent(new Event('visibilitychange')) }) // returning to the tab triggers the fetch
    expect(await screen.findByText('Manager unreachable, retrying in 15 s')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: new RegExp(`^${s.name}`) })).toBeInTheDocument()
  })

  test('metrics as dl, tables with row header and scrollable region', async () => {
    await show()
    const dl = (await screen.findByText('CPU', { selector: 'dt' })).closest('dl')!
    expect(within(dl).getByText('41 %')).toBeInTheDocument()
    expect(within(dl).getByText('/var')).toBeInTheDocument()
    const cont = screen.getByRole('region', { name: 'Containers' })
    const row = within(cont).getByRole('rowheader', { name: 'photoprism' }).closest('tr')!
    expect(row).toHaveTextContent('healthy')
    expect(row).toHaveTextContent('512.0 MB')
  })

  test('file systems and network as tables with row header and scrollable region', async () => {
    const user = userEvent.setup()
    await show()
    await user.click(screen.getByRole('link', { name: 'File systems' }))
    const region = await screen.findByRole('region', { name: 'File systems' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(within(region).getByRole('rowheader', { name: '/var' })).toBeInTheDocument()
    expect(within(region).getAllByRole('columnheader').length).toBe(7)
    await user.click(screen.getByRole('link', { name: 'Network' }))
    const net = await screen.findByRole('region', { name: 'Network' })
    expect(within(net).getByRole('rowheader', { name: 'eth0' })).toBeInTheDocument()
  })

  test('a snapshot without temperature and Docker shows "not available", no empty table without a notice', async () => {
    await show({ snapshot: { timestamp: snapshotSau.timestamp, host: { cpu: { usage_percent: 5 } } } })
    expect(await screen.findAllByText('not available')).not.toHaveLength(0)
    expect(screen.getByText('Temperature', { selector: 'dt' }).nextElementSibling).toHaveTextContent('not available')
    expect(screen.getByText('Docker is not available on this server.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Containers' })).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('link', { name: 'File systems' }))
    expect(await screen.findByText('No file systems reported.')).toBeInTheDocument()
  })

  test('a Windows agent shows its version under the uptime and no Docker table', async () => {
    await show({ snapshot: { timestamp: snapshotSau.timestamp, docker: null, host: { uptime_seconds: 3600, os: { family: 'windows', name: 'Windows Server 2022 Standard (21H2)' } } } })
    expect(await screen.findByText('Windows Server 2022 Standard (21H2)')).toBeInTheDocument()
    expect(screen.getByText('Docker is not available on this server.')).toBeInTheDocument()
  })

  test('pending updates and the restart flag get their own tile, hosts without them none', async () => {
    await show({ snapshot: { timestamp: snapshotSau.timestamp, host: { uptime_seconds: 60, updates: { pending: 12, security: 3, reboot_required: true } } } })
    const tile = (await screen.findByText('Updates', { selector: 'dt' })).parentElement!
    expect(tile).toHaveTextContent('12')
    expect(tile).toHaveTextContent('3 security · Restart required')
  })

  test('an apt host without pending updates reads "None"', async () => {
    await show({ snapshot: { timestamp: snapshotSau.timestamp, host: { uptime_seconds: 60, updates: { pending: 0, security: 0, reboot_required: false } } } })
    expect((await screen.findByText('Updates', { selector: 'dt' })).nextElementSibling).toHaveTextContent('None')
  })

  test('a host without update data shows no updates tile', async () => {
    await show({ snapshot: { timestamp: snapshotSau.timestamp, host: { uptime_seconds: 60, updates: { pending: null, security: null, reboot_required: null } } } })
    await screen.findByText('Uptime', { selector: 'dt' })
    expect(screen.queryByText('Updates', { selector: 'dt' })).not.toBeInTheDocument()
  })

  test.each(['', '/containers', '/file-systems'])('a snapshot still loading shows a placeholder, no empty state (tab "%s")', async (tab) => {
    const s = data()
    server.use(sessionResponse(sessionAdmin), http.get(`${BASE}/servers/${s.id}/snapshot`, () => new Promise<never>(() => {})))
    const { container } = showApp(`/server/${s.id}${tab}`)
    await screen.findByRole('navigation', { name: 'Server sections' })
    await act(() => new Promise((r) => setTimeout(r, 500))) // past the Suspense fallback, which looks the same (React shows it for at least 300 ms)
    expect(container.querySelector('main [aria-busy="true"]')).toBeInTheDocument()
    for (const text of ['not available', 'Docker is not available on this server.', 'No file systems reported.']) expect(screen.queryByText(text)).not.toBeInTheDocument()
  })

  test('a failed snapshot shows the error, no empty state; the charts stay', async () => {
    const s = data()
    server.use(sessionResponse(sessionAdmin), http.get(`${BASE}/servers/${s.id}/snapshot`, () => problem(500, 'Snapshot broken')))
    showApp(`/server/${s.id}`)
    expect(await screen.findByText('Snapshot broken')).toBeInTheDocument()
    expect(screen.queryByText('not available')).not.toBeInTheDocument()
    expect(screen.queryByText('Docker is not available on this server.')).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 3, name: 'CPU' })).toBeInTheDocument()
  })

  test('without a snapshot (404) the page stays usable', async () => {
    await show({ snapshot: null })
    expect((await screen.findAllByText('not available')).length).toBeGreaterThan(0)
  })

  test('a pairing error shows the hint about pair reset', async () => {
    await show({ server: { ...serverSau, status: 'error', security: 'mtls', last_error: 'Zertifikat abgelehnt' } })
    expect(await screen.findByText(/Zertifikat abgelehnt/)).toBeInTheDocument()
    expect(screen.getByText('python -m moni.cli pair reset')).toBeInTheDocument()
    expect(screen.getByText(/Reset the agent with/)).toBeInTheDocument()
  })

  test('last_error appears once', async () => {
    await show({ server: { ...serverSau, status: 'error', security: 'mtls', last_error: 'Zertifikat abgelehnt' } })
    await screen.findByText(/Zertifikat abgelehnt/)
    expect(screen.getAllByText(/Zertifikat abgelehnt/)).toHaveLength(1)
  })

  test('a token server with an error does not get the hint', async () => {
    await show({ server: { ...serverSau, status: 'error', security: 'token', last_error: 'Timeout' } })
    expect(await screen.findByText(/Timeout/)).toBeInTheDocument()
    expect(screen.queryByText(/pair reset/)).not.toBeInTheDocument()
  })

  test('a viewer sees no actions', async () => {
    await show({}, sessionViewer)
    expect(screen.queryByRole('button', { name: /Mute|Unmute|Disable|Enable/ })).not.toBeInTheDocument()
  })

  test('container history expands via a button, aria-expanded toggles, query with label=name:…', async () => {
    const user = userEvent.setup()
    await show()
    const button = await screen.findByRole('button', { name: 'History of photoprism' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(requests.some((u) => u.searchParams.get('label') === 'name:photoprism')).toBe(false)
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toHaveTextContent('photoprism/photoprism:latest')
    await waitFor(() => expect(requests.some((u) => u.searchParams.get('metric') === 'moni_container_cpu_usage_percent' && u.searchParams.get('label') === 'name:photoprism')).toBe(true))
    expect(requests.some((u) => u.searchParams.get('metric') === 'moni_container_memory_usage_bytes' && u.searchParams.get('label') === 'name:photoprism')).toBe(true)
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toBeNull()
  })

  test('server detail without axe violations', async () => {
    const user = userEvent.setup()
    const { container } = await show({ alerts: [alertSau] })
    await user.click(await screen.findByRole('button', { name: 'History of photoprism' }))
    await screen.findAllByText(/avg/)
    expect(await axe(container)).toHaveNoViolations()
  })
})

const many = (n: number): Snapshot => ({
  ...snapshotSau,
  containers: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `dienst-${i}`, image: 'x:1', status: 'running', health: 'none', cpu_percent: 1, memory_usage_bytes: 1024, restart_count: 0, uptime_seconds: 60 })),
})

describe('Tabs', () => {
  test('tabs are links with aria-current and keep the time range', async () => {
    const user = userEvent.setup()
    await show()
    const tab = screen.getByRole('navigation', { name: 'Server sections' })
    const net = within(tab).getByRole('link', { name: 'Network' })
    expect(within(tab).getByRole('link', { name: 'Summary' })).toHaveAttribute('aria-current', 'page')
    expect(within(tab).getByRole('link', { name: /Containers/ })).toHaveTextContent('2')
    await user.click(await screen.findByRole('button', { name: '7 days' })) // the summary loads as its own chunk
    await user.click(net)
    await waitFor(() => expect(net).toHaveAttribute('aria-current', 'page'))
    expect(net).toHaveFocus() // switching tabs does not take focus to the heading
    expect(within(tab).getByRole('link', { name: 'Summary' })).not.toHaveAttribute('aria-current')
    expect(await screen.findByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(tab).getByRole('link', { name: 'Summary' }))
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('the time range sits in the header row and applies to all tabs', async () => {
    const user = userEvent.setup()
    await show()
    const group = () => screen.getAllByRole('group', { name: 'Time range' })
    expect(within(screen.getByRole('heading', { level: 1 }).closest('header')!).getByRole('group', { name: 'Time range' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: '7 days' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Server sections' })).getByRole('link', { name: 'Network' }))
    expect(await screen.findByRole('region', { name: /Network/ })).toBeInTheDocument()
    expect(group()).toHaveLength(1)
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
  })

  test.each(['/file-systems', '/alerts'])('there is no time range on %s', async (tab) => {
    await show({}, sessionAdmin, tab)
    expect(screen.queryByRole('group', { name: 'Time range' })).not.toBeInTheDocument()
  })

  test('opening /server/1/file-systems directly shows only the file systems', async () => {
    await show({}, sessionAdmin, '/file-systems')
    expect(await screen.findByRole('region', { name: 'File systems' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Containers' })).not.toBeInTheDocument()
    expect(screen.queryByText('CPU', { selector: 'dt' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: /^History of the/ })).not.toBeInTheDocument()
  })

  test('the summary shows at most 5 containers and links to all', async () => {
    await show({ snapshot: many(7) })
    const cont = await screen.findByRole('region', { name: 'Containers' })
    expect(within(cont).getAllByRole('rowheader')).toHaveLength(5)
    expect(screen.getByRole('link', { name: 'View all 7' })).toHaveAttribute('href', `/server/${serverSau.id}/containers`)
  })

  test('container problems come first and carry a status badge, also in the shortened summary', async () => {
    const healthy = many(6).containers!
    const bad = (name: string, status: string, health: string) => ({ ...healthy[0], id: name, name, status, health })
    await show({ snapshot: { ...snapshotSau, containers: [...healthy, bad('sick', 'running', 'unhealthy'), bad('stopped', 'exited', 'none')] } })
    const cont = await screen.findByRole('region', { name: 'Containers' })
    expect(within(cont).getAllByRole('rowheader').map((r) => r.textContent)).toEqual(['stopped', 'sick', 'dienst-0', 'dienst-1', 'dienst-2'])
    expect(within(cont).getByText('exited')).toHaveClass('text-crit-text')
    expect(within(cont).getByText('unhealthy')).toHaveClass('text-warn-text')
  })

  test('the Containers tab shows all containers', async () => {
    await show({ snapshot: many(7) }, sessionAdmin, '/containers')
    const cont = await screen.findByRole('region', { name: 'Containers' })
    expect(within(cont).getAllByRole('rowheader')).toHaveLength(7)
    expect(screen.queryByRole('link', { name: /View all \d+/ })).not.toBeInTheDocument()
  })

  test('the Containers tab names the history time range in words', async () => {
    await show({ snapshot: many(2) }, sessionAdmin, '/containers')
    expect(await screen.findByText('History of the last 24 hours')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '7 days' }))
    expect(screen.getByText('History of the last 7 days')).toBeInTheDocument()
  })

  test('unknown server in a tab too: /server/999/network', async () => {
    server.use(sessionResponse(sessionAdmin), http.get(`${BASE}/servers/999`, () => problem(404, 'gone')))
    showApp('/server/999/network')
    expect(await screen.findByText('Server not found.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Network' })).not.toBeInTheDocument()
  })

  test('the Alerts tab shows only alerts of this server', async () => {
    const foreign: Alert = { ...alertSau, rule: { id: 5, name: 'Other alert' }, server: { id: 12, name: 'nas' } }
    const entry = (id: number, server_id: number, rule_name: string): HistoryEntry => ({ id, ts: new Date().toISOString(), rule_id: 1, rule_name, server_id, server_name: 'x', labels: {}, event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false })
    await show({ alerts: [alertSau, foreign], historyEntries: [entry(1, serverSau.id, 'Eigenes Ereignis')] }, sessionAdmin, '/alerts')
    expect(await screen.findByRole('heading', { level: 2, name: '1 open alert' })).toBeInTheDocument()
    expect(screen.getAllByText('File system full').length).toBeGreaterThan(0)
    expect(screen.queryByText('Other alert')).not.toBeInTheDocument()
    expect(await screen.findByText('Eigenes Ereignis')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'All alerts' })).toHaveAttribute('href', '/alerts')
  })
})

describe('Alerts tab history', () => {
  test('load older fetches the next page', async () => {
    const user = userEvent.setup()
    const entry = (id: number, rule_name: string): HistoryEntry => ({ id, ts: new Date().toISOString(), rule_id: 1, rule_name, server_id: serverSau.id, server_name: 'x', labels: {}, event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false })
    await show({ historyPage: (before) => (before ? { entries: [entry(1, 'Second page')], next_before: null } : { entries: [entry(2, 'First page')], next_before: 2 }) }, sessionAdmin, '/alerts')
    await user.click(await screen.findByRole('button', { name: 'Load older' }))
    expect(await screen.findByText('Second page')).toBeInTheDocument()
    expect(screen.getByText('First page')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()
  })
})

describe('mute and disable', () => {
  const muted = (response?: () => Response | Promise<Response>) => {
    const body: { until: string }[] = []
    server.use(http.put(`${BASE}/servers/${serverSau.id}/mute`, async ({ request }) => {
      body.push((await request.json()) as { until: string })
      return response ? response() : HttpResponse.json(serverSau)
    }))
    return body
  }

  test('mute sends ISO with Z, at most 30 days; error 422 appears in the dialog', async () => {
    const user = userEvent.setup()
    const body = muted()
    await show()
    await user.click(screen.getByRole('button', { name: 'Mute …' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mute server' })

    // too far in the future: message at the field, no request
    await user.click(within(dialog).getByRole('radio', { name: 'Custom time' }))
    const field = within(dialog).getByLabelText('Time')
    await user.type(field, '2099-01-01T08:00')
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    expect(await within(dialog).findByText('Choose at most 30 days ahead.')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(body).toHaveLength(0)

    // 422 from the API appears unchanged in the dialog
    server.use(http.put(`${BASE}/servers/${serverSau.id}/mute`, () => problem(422, 'Mute must be in the future and last at most 30 days')))
    await user.click(within(dialog).getByRole('radio', { name: '4 h' }))
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    expect(await within(dialog).findByText(/last at most 30 days/)).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  test('1 h sends UTC with Z and closes the dialog', async () => {
    const user = userEvent.setup()
    const body = muted()
    await show()
    const ago = Date.now()
    await user.click(screen.getByRole('button', { name: 'Mute …' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: '1 h' }))
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    await waitFor(() => expect(body).toHaveLength(1))
    expect(body[0]!.until).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/)
    expect(Date.parse(body[0]!.until) - ago).toBeGreaterThan(3_590_000)
    expect(Date.parse(body[0]!.until) - ago).toBeLessThan(3_620_000)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText(/muted until/)).toBeInTheDocument()
  })

  test('dialog: Esc closes and focus returns to the button', async () => {
    const user = userEvent.setup()
    await show()
    const button = screen.getByRole('button', { name: 'Mute …' })
    await user.click(button)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(button).toHaveFocus()
    await user.click(button)
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(button).toHaveFocus()
  })

  test('muted server: unmute via DELETE', async () => {
    const user = userEvent.setup()
    let called = false
    server.use(http.delete(`${BASE}/servers/${serverSau.id}/mute`, () => { called = true; return new HttpResponse(null, { status: 204 }) }))
    await show({ server: { ...serverSau, muted_until: new Date(Date.now() + 3600_000).toISOString() } })
    expect(screen.queryByRole('button', { name: 'Mute …' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unmute' }))
    await waitFor(() => expect(called).toBe(true))
    expect(await screen.findByText('Unmuted.')).toBeInTheDocument()
  })

  test('disable asks first and sends PATCH {enabled:false}; enable at once', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    server.use(http.patch(`${BASE}/servers/${serverOne.id}`, async ({ request }) => { patches.push(await request.json()); return HttpResponse.json(serverOne) }))
    await show({ server: serverOne })
    await user.click(screen.getByRole('button', { name: 'Disable' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disable server' })
    expect(dialog).toHaveTextContent('will no longer be polled')
    expect(patches).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(patches).toEqual([{ enabled: false }]))
  })

  test('a disabled server offers enable', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    server.use(http.patch(`${BASE}/servers/${serverOne.id}`, async ({ request }) => { patches.push(await request.json()); return HttpResponse.json(serverOne) }))
    await show({ server: { ...serverOne, enabled: false } })
    await user.click(screen.getByRole('button', { name: 'Enable' }))
    await waitFor(() => expect(patches).toEqual([{ enabled: true }]))
  })
})

describe('Network tab', () => {
  const instants = (...values: number[]): HistoryPoint[] => values.map((w, i) => [new Date(Date.UTC(2026, 10, 11, 9, 0, i * 15)).toISOString(), w])
  const empty = () => [] as { labels: Record<string, string>; points: HistoryPoint[] }[]
  const eth0 = (...values: number[]) => [{ labels: { interface: 'eth0' }, points: instants(...values) }]
  const rowOf = (name: string) => within(screen.getByRole('region', { name: 'Network' })).getByRole('rowheader', { name }).closest('tr')!
  const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((z) => z.textContent)
  const net = (d: Data = {}) => show(d, sessionAdmin, '/network')

  test('the Network tab shows packets, errors and drops per interface', async () => {
    await net({ seriesList: (m) => (m === 'moni_network_receive_errors' ? eth0(0, 4) : m === 'moni_network_transmit_errors' ? eth0(0, 1) : m === 'moni_network_receive_packets' ? eth0(0, 1500) : m === 'moni_network_transmit_packets' ? eth0(0, 750) : empty()) })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(cells(rowOf('eth0'))[3]).toBe('5'))
    expect(cells(rowOf('eth0'))[2]).toBe('150')
    expect(cells(rowOf('eth0'))[4]).toBe('not available')
    expect(screen.getByRole('heading', { level: 3, name: 'Errors and dropped packets · eth0' })).toBeInTheDocument()
  })

  test('error rates in the chart per minute', async () => {
    const withRate = [{ labels: { interface: 'eth0' }, points: [[new Date(Date.UTC(2026, 10, 11, 9, 0, 0)).toISOString(), 0], [new Date(Date.UTC(2026, 10, 11, 9, 5, 0)).toISOString(), 10]] as HistoryPoint[] }]
    await net({ seriesList: (m) => (m === 'moni_network_receive_errors' ? withRate : empty()) })
    const image = await screen.findByRole('img', { name: /Errors and dropped packets/ })
    expect(image.getAttribute('aria-label')).toContain(`${formatValue('moni_network_receive_errors', 2)}/min`)
  })

  test('an error counter with a drop counts the new reading', async () => {
    await net({ seriesList: (m) => (m === 'moni_network_receive_errors' ? eth0(100, 3) : m === 'moni_network_transmit_errors' ? eth0(0, 0) : empty()) })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(cells(rowOf('eth0'))[3]).toBe('3'))
  })

  test('TCP table with host and containers', async () => {
    const snapshot: Snapshot = { ...snapshotSau, host: { ...snapshotSau.host, tcp: { established: 12, listen: 5, time_wait: 3, close_wait: 0, other: 1 } }, containers: [{ id: 'w', name: 'web', status: 'running', tcp: { established: 7, listen: 2, time_wait: 0, close_wait: 1, other: 0 } }, { id: 'r', name: 'redis', status: 'exited', tcp: null }] }
    await net({ snapshot })
    const tcp = await screen.findByRole('region', { name: 'TCP connections' })
    const z = (n: string) => within(within(tcp).getByRole('rowheader', { name: n }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent)
    expect(z('Host')).toEqual(['12', '5', '3', '0', '1'])
    expect(z('web')).toEqual(['7', '2', '0', '1', '0'])
    expect(within(tcp).queryByRole('rowheader', { name: 'redis' })).not.toBeInTheDocument()
  })

  test('traffic per container from history', async () => {
    const snapshot: Snapshot = { ...snapshotSau, containers: [{ id: 'w', name: 'web', status: 'running' }, { id: 'd', name: 'db', status: 'running' }] }
    await net({ snapshot, seriesList: (m) => (m === 'moni_container_network_receive_bytes' ? [{ labels: { name: 'web' }, points: instants(0, 1500) }] : undefined) })
    const reg = await screen.findByRole('region', { name: 'Traffic per container' })
    await waitFor(() => expect(within(within(reg).getByRole('rowheader', { name: 'web' }).closest('tr')!).getAllByRole('cell')[0]).toHaveTextContent('100 B/s'))
    expect(within(within(reg).getByRole('rowheader', { name: 'db' }).closest('tr')!).getAllByRole('cell')[0]).toHaveTextContent('not available')
  })

  test('agent 2.1: Network tab without the new fields', async () => {
    await net({ seriesList: empty })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(cells(rowOf('eth0')).slice(0, 5)).toEqual(Array(5).fill('not available')))
    expect(cells(rowOf('eth0'))[5]).toBe('5.6 GB')
    expect(screen.getByText('No connection data. The agent provides it from version 2.2.')).toBeInTheDocument()
    expect(screen.getByText('No history per container yet.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 3, name: /Errors and dropped/ })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('NaN')
  })

  test('Network tab without axe violations', async () => {
    const snapshot: Snapshot = { ...snapshotSau, host: { ...snapshotSau.host, tcp: { established: 1, listen: 1, time_wait: 0, close_wait: 0, other: 0 } } }
    const { container } = await net({ snapshot, seriesList: (m) => (m.startsWith('moni_network_') ? eth0(0, 5) : empty()) })
    await screen.findByRole('region', { name: 'TCP connections' })
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('Container columns', () => {
  const headers = () => within(screen.getByRole('region', { name: 'Containers' })).getAllByRole('columnheader').map((h) => h.textContent)

  test('five default columns; Image and Running for on request, remembered per table', async () => {
    const user = userEvent.setup()
    await show()
    await screen.findByRole('rowheader', { name: /photoprism/ })
    expect(headers()).toEqual(['Name', 'State', 'Health check', 'CPU', 'RAM'])
    await user.click(screen.getByRole('button', { name: /Columns/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Image' }))
    expect(headers()).toEqual(['Name', 'Image', 'State', 'Health check', 'CPU', 'RAM'])
    expect(JSON.parse(localStorage.getItem('moni.columns.containers')!)).toContain('image')
    expect(localStorage.getItem('moni.columns.servers')).toBeNull()
  })

  test('the history row spans exactly the shown columns', async () => {
    const user = userEvent.setup()
    await show()
    const button = await screen.findByRole('button', { name: 'History of photoprism' })
    await user.click(button)
    const cell = document.getElementById(button.getAttribute('aria-controls')!)!.querySelector('td')!
    expect(cell).toHaveAttribute('colspan', '5')
  })
})

describe('Availability and storage forecast', () => {
  const fs = (extra: Partial<Forecast['filesystems'][number]>): Forecast['filesystems'][number] => ({
    mountpoint: '/var', labels: { mountpoint: '/var', device: '/dev/sdb1', fstype: 'xfs' }, size_bytes: 100 * 1024 ** 3, used_bytes: 81 * 1024 ** 3, percent: 81,
    enough_data: true, growth_bytes_per_day: 1024 ** 3, days_until_full: 19, full_at: '2026-11-30T09:00:00Z', ...extra,
  })

  test('the summary shows overall availability and the soonest full file system', async () => {
    const to = new Date()
    const from = new Date(to.getTime() - 30 * 86400_000)
    const hour = new Date(to.getTime() - 3 * 3600_000)
    hour.setUTCMinutes(0, 0, 0)
    await show({
      availability: { from: from.toISOString(), to: to.toISOString(), since: new Date(to.getTime() - 4 * 3600_000).toISOString(), bucket_seconds: 900, minutes_per_bucket: [[hour.toISOString(), 15]] },
      forecast: { days: 14, filesystems: [fs({ mountpoint: '/', labels: { mountpoint: '/' }, enough_data: false, growth_bytes_per_day: null, days_until_full: null, full_at: null, percent: 44 }), fs({})] },
    })
    const avail = await screen.findByRole('region', { name: 'Availability' })
    expect(await within(avail).findByRole('img', { name: /Availability per day, last 30 days: .* overall/ })).toBeInTheDocument()
    const forecast = screen.getByRole('region', { name: 'Storage forecast' })
    const items = within(forecast).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('/var')
    expect(items[0]).toHaveTextContent(/full in about 19 days around/)
    expect(items[1]).toHaveTextContent('not enough data yet')
  })

  test('without data: availability says so, the forecast card stays away', async () => {
    await show()
    const avail = await screen.findByRole('region', { name: 'Availability' })
    expect(await within(avail).findByText('No data yet.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Storage forecast' })).not.toBeInTheDocument()
  })

  test('the file systems tab shows the forecast per mount point', async () => {
    const user = userEvent.setup()
    await show({ forecast: { days: 14, filesystems: [fs({ days_until_full: 5, full_at: null })] } })
    await user.click(screen.getByRole('link', { name: 'File systems' }))
    const region = await screen.findByRole('region', { name: 'File systems' })
    const row = within(region).getByRole('rowheader', { name: '/var' }).closest('tr')!
    await waitFor(() => expect(row).toHaveTextContent('full in about 5 days'))
  })
})

test('a forecast for a replaced disk on the same mount point is not shown', async () => {
  const user = userEvent.setup()
  await show({ forecast: { days: 14, filesystems: [{ mountpoint: '/var', labels: { mountpoint: '/var', device: '/dev/sda1', fstype: 'ext4' }, size_bytes: 1, used_bytes: 1, percent: 99, enough_data: true, growth_bytes_per_day: 1, days_until_full: 2, full_at: null }] } })
  await user.click(screen.getByRole('link', { name: 'File systems' }))
  const region = await screen.findByRole('region', { name: 'File systems' })
  const row = within(region).getByRole('rowheader', { name: '/var' }).closest('tr')!
  await new Promise((r) => setTimeout(r, 50))
  expect(row).not.toHaveTextContent('full in about')
})

describe('disks, inodes, services and processes', () => {
  const snapshot: Snapshot = {
    ...snapshotSau,
    host: {
      ...snapshotSau.host,
      filesystems: [{ mountpoint: '/', device: 'sda1', fstype: 'ext4', total_bytes: 100, used_bytes: 50, usage_percent: 50, inodes_usage_percent: 91 }],
      disks: [{ device: 'sda', read_bytes_per_second: 2048, write_bytes_per_second: 0, busy_percent: 12.5 }],
      services: [{ name: 'nginx', running: true }, { name: 'backup', running: false }],
      watched_processes: [{ name: 'postgres', count: 3 }, { name: 'redis', count: 0 }],
    },
  }

  test('the file systems tab shows inodes and disk load', async () => {
    await show({ snapshot }, sessionAdmin, '/file-systems')
    const fs = await screen.findByRole('region', { name: 'File systems' })
    expect(within(fs).getByRole('rowheader', { name: '/' }).closest('tr')).toHaveTextContent('91 % critical')
    const disks = screen.getByRole('region', { name: 'Disks' })
    expect(within(disks).getByRole('rowheader', { name: 'sda' }).closest('tr')).toHaveTextContent('12.5 %')
  })

  test('the services tab counts what is down and shows each state in words', async () => {
    const user = userEvent.setup()
    await show({ snapshot })
    await user.click(await screen.findByRole('link', { name: /^Services/ }))
    const services = await screen.findByRole('region', { name: 'Services' })
    expect(within(services).getByRole('rowheader', { name: 'backup' }).closest('tr')).toHaveTextContent('Stopped')
    const processes = screen.getByRole('region', { name: 'Watched processes' })
    expect(within(processes).getByRole('rowheader', { name: 'redis' }).closest('tr')).toHaveTextContent('None running')
    expect(within(processes).getByRole('rowheader', { name: 'postgres' }).closest('tr')).toHaveTextContent('3')
  })

  test('script checks appear with their state and message', async () => {
    const user = userEvent.setup()
    await show({ snapshot: { ...snapshotSau, host: { ...snapshotSau.host, script_checks: [
      { name: 'backup', status: 'warning', text: 'last run 30 h ago', duration_seconds: 0.1, ran_at: '2026-11-11T09:00:00Z' },
      { name: 'raid', status: 'ok', text: '', duration_seconds: 0.1, ran_at: '2026-11-11T09:00:00Z' },
    ] } } })
    await user.click(await screen.findByRole('link', { name: /^Services\s*1/ }))
    const table = await screen.findByRole('region', { name: 'Script checks' })
    expect(within(table).getByRole('rowheader', { name: 'backup' }).closest('tr')).toHaveTextContent('Warninglast run 30 h ago')
    expect(within(table).getByRole('rowheader', { name: 'raid' }).closest('tr')).toHaveTextContent('OK–')
  })

  test('without watched names there is no services tab', async () => {
    await show()
    await screen.findByRole('link', { name: /^Network/ })
    expect(screen.queryByRole('link', { name: /^Services/ })).not.toBeInTheDocument()
  })
})

describe('logs', () => {
  test('an admin reads the last lines of a container; errors are shown in words', async () => {
    const user = userEvent.setup()
    const asked: URL[] = []
    server.use(http.get(`${BASE}/servers/${serverSau.id}/logs`, ({ request }) => {
      const u = new URL(request.url)
      asked.push(u)
      if (u.searchParams.get('name') === 'gone') return problem(404, 'Unknown container or service, or nothing logged yet')
      return HttpResponse.json({ kind: 'container', name: 'web', lines: [
        { time: '2026-11-11T09:00:01Z', stream: 'stdout', priority: null, text: 'listening on :80' },
        { time: null, stream: 'stderr', priority: null, text: 'warning: slow' },
      ] })
    }))
    const { container } = await show()
    await user.click(await screen.findByRole('link', { name: /^Logs/ }))
    await user.type(await screen.findByRole('combobox', { name: 'Name' }), 'web')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Lines' }), '200')
    await user.click(screen.getByRole('button', { name: 'Show logs' }))
    const list = await screen.findByRole('list', { name: 'Log lines, oldest first' })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('listening on :80')
    expect(asked[0]!.searchParams.get('kind')).toBe('container')
    expect(asked[0]!.searchParams.get('lines')).toBe('200')
    expect(await axe(container)).toHaveNoViolations()
    await user.clear(screen.getByRole('combobox', { name: 'Name' }))
    await user.type(screen.getByRole('combobox', { name: 'Name' }), 'gone')
    await user.click(screen.getByRole('button', { name: 'Show logs' }))
    expect(await screen.findByText(/could not be read: Unknown container/)).toBeInTheDocument()
  })

  test('viewers have no logs tab', async () => {
    await show({}, sessionViewer)
    await screen.findByRole('link', { name: /^Network/ })
    expect(screen.queryByRole('link', { name: /^Logs/ })).not.toBeInTheDocument()
  })

  test('no logs tab for a server that connects to the manager', async () => {
    await show({ server: { ...serverSau, connection: 'push' } })
    await screen.findByRole('link', { name: /^Network/ })
    expect(screen.queryByRole('link', { name: /^Logs/ })).not.toBeInTheDocument()
  })
})

describe('agent updates', () => {
  test('an admin sees that the agent is outdated and the command for the host', async () => {
    const cmd = 'sudo docker compose --project-directory /opt/moni-agent pull'
    await show({ server: { ...serverSau, agent_version: '3.0.0', update_available: true, update_command: cmd } })
    expect(screen.getByText('Agent 3.0.0 (update available)', { exact: false })).toBeInTheDocument()
    expect(screen.getByText(cmd)).toBeInTheDocument()
  })

  test('a Windows agent gets the hint to install.ps1', async () => {
    await show({ server: { ...serverSau, os_family: 'windows', update_available: true } })
    expect(screen.getByText(/run install.ps1 again/)).toBeInTheDocument()
  })

  test('a Windows agent that updates itself says so, and a failed update shows its reason', async () => {
    const auto = { enabled: true, requested: '3.1.0', last_result: { version: '3.1.0', ok: false, message: 'The downloaded zip does not match the checksum of the release', at: 1 } }
    await show({ server: { ...serverSau, os_family: 'windows', update_available: true, agent_info: { version: '3.0.0', auto_update: auto } } })
    expect(screen.getByText(/updates itself \(MONI_AUTO_UPDATE\)/)).toBeInTheDocument()
    expect(screen.queryByText(/run install.ps1 again/)).not.toBeInTheDocument()
    expect(screen.getByText('The automatic update to 3.1.0 failed: The downloaded zip does not match the checksum of the release')).toBeInTheDocument()
  })

  test('a viewer sees no update notice', async () => {
    await show({ server: { ...serverSau, os_family: 'windows', update_available: true } }, sessionViewer)
    expect(screen.queryByText(/run install.ps1 again/)).not.toBeInTheDocument()
  })
})
