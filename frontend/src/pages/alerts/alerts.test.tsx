import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Alert, Channel, Rule, HistoryEntry } from '../../api/types'
import { alertSau, allServers, emailChannel, webhookChannel, ruleCpu, ruleFileSystem, sessionAdmin, sessionViewer } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { BASE, problem, server, sessionResponse } from '../../test/server'

const entry = (id: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id, ts: '2026-11-11T09:14:00Z', rule_id: 1, rule_name: 'File system full', server_id: 11, server_name: 'sau-index', labels: { mountpoint: '/var' },
  event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false, ...extra,
})

interface Data { alerts?: Alert[]; rules?: Rule[]; channels?: Channel[]; history?: (url: URL) => { entries: HistoryEntry[]; next_before: number | null } }
const requests: { method: string; url: URL; body: unknown }[] = []

function data(d: Data = {}) {
  requests.length = 0
  server.use(
    http.get(`${BASE}/servers`, () => HttpResponse.json(allServers)),
    http.get(`${BASE}/alerts`, () => HttpResponse.json(d.alerts ?? [alertSau])),
    http.get(`${BASE}/alert-rules`, () => HttpResponse.json(d.rules ?? [ruleFileSystem, ruleCpu])),
    http.get(`${BASE}/alert-channels`, () => HttpResponse.json(d.channels ?? [webhookChannel, emailChannel])),
    http.get(`${BASE}/alert-settings`, () => HttpResponse.json({ remind_minutes: 240, flap_firings: 3 })),
    http.get(`${BASE}/alerts/history`, ({ request }) => {
      const url = new URL(request.url)
      requests.push({ method: 'GET', url, body: null })
      return HttpResponse.json(d.history ? d.history(url) : { entries: [entry(3), entry(2, { event: 'resolved', severity: 'critical', reason: 'Container entfernt' })], next_before: null })
    }),
  )
}
const show = async (path: string, s = sessionAdmin, h1 = 'Alerts') => {
  server.use(sessionResponse(s))
  const r = showApp(path)
  await screen.findByRole('heading', { level: 1, name: h1 })
  return r
}
const record = (method: 'post' | 'patch' | 'put' | 'delete', path: string, response: () => Response | Promise<Response>) =>
  server.use(http[method](`${BASE}${path}`, async ({ request }) => {
    requests.push({ method: request.method, url: new URL(request.url), body: request.method === 'DELETE' ? null : await request.json().catch(() => null) })
    return response()
  }))
const last = () => requests[requests.length - 1]!

describe('Section navigation', () => {
  test('the section navigation consists of links with aria-current', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts')
    const nav = screen.getByRole('navigation', { name: 'Alert sections' })
    const isOpen = within(nav).getByRole('link', { name: /Open/ })
    expect(isOpen).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'History' })).not.toHaveAttribute('aria-current')
    expect(within(nav).getAllByRole('link')).toHaveLength(5)
    expect(within(nav).queryByRole('tab')).not.toBeInTheDocument()
    await user.click(within(nav).getByRole('link', { name: 'Rules' }))
    await screen.findByRole('region', { name: 'Rules' })
    expect(screen.queryByRole('heading', { level: 2, name: 'Rules' })).toBeNull() // the tab already says it
    // the page is rebuilt (error boundary per path), so find the navigation again
    expect(within(screen.getByRole('navigation', { name: 'Alert sections' })).getByRole('link', { name: 'Rules' })).toHaveAttribute('aria-current', 'page')
    expect(document.title).toBe('Alert rules – moni')
  })
})

describe('Open', () => {
  test('list with severity, rule · server, plain-text labels, value with threshold and muted server', async () => {
    data({ alerts: [{ ...alertSau, muted: true }, { ...alertSau, rule: { id: 2, name: 'CPU high' }, server: { id: 10, name: 'pi' }, labels: {}, severity: 'critical', value: 93 }] })
    await show('/alerts')
    const rows = await screen.findAllByRole('listitem')
    const critical = rows.find((z) => z.textContent?.includes('CPU high'))!
    expect(critical).toHaveTextContent('Critical')
    expect(critical).toHaveTextContent('CPU high · pi')
    const warning = rows.find((z) => z.textContent?.includes('File system full'))!
    expect(warning).toHaveTextContent('Warning')
    expect(warning).toHaveTextContent('File system full · sau-index')
    expect(warning).toHaveTextContent('Mount point /var')
    await waitFor(() => expect(warning).toHaveTextContent('81 % (from 75 %)'))
    expect(warning).toHaveTextContent('for 2 h')
    expect(critical).not.toHaveTextContent('muted')
    expect(screen.getByRole('heading', { level: 2, name: '2 open alerts' })).toBeInTheDocument()
  })

  test('a flapping alert says so', async () => {
    data({ alerts: [{ ...alertSau, flapping_since: new Date(Date.now() - 20 * 60_000).toISOString() }] })
    await show('/alerts')
    const row = (await screen.findAllByRole('listitem')).find((z) => z.textContent?.includes('File system full'))!
    expect(row).toHaveTextContent('Flapping for 20 min: changes are recorded, not sent')
  })

  test('without alerts: empty state', async () => {
    data({ alerts: [] })
    await show('/alerts')
    expect(await screen.findByText('No open alerts.')).toBeInTheDocument()
  })
})

describe('History', () => {
  test('a flapping alert shows as "flapping" in the history', async () => {
    data({ history: () => ({ entries: [entry(5, { event: 'flapping', reason: 'started' })], next_before: null }) })
    await show('/alerts/history')
    expect(await screen.findByText('flapping')).toBeInTheDocument()
  })

  test('a vanished container or disk shows as "no longer reported"', async () => {
    data({ history: () => ({ entries: [entry(5, { event: 'missing', reason: null })], next_before: null }) })
    await show('/alerts/history')
    const table = await screen.findByRole('table')
    expect(await within(table).findByText('no longer reported')).toBeInTheDocument()
  })

  test('history pages with before=next_before and the server filter resets', async () => {
    data({ history: (url) => (url.searchParams.get('before') === '3' ? { entries: [entry(2, { event: 'changed', reason: 'warning → critical' })], next_before: null } : { entries: [entry(4), entry(3, { event: 'reminder' })], next_before: 3 }) })
    const user = userEvent.setup()
    await show('/alerts/history')
    const table = await screen.findByRole('table')
    await within(table).findAllByRole('row')
    expect(requests[0]!.url.searchParams.get('limit')).toBe('50')
    expect(requests[0]!.url.searchParams.has('before')).toBe(false)
    expect(within(table).getByRole('columnheader', { name: 'Severity' })).toBeInTheDocument()
    expect(within(table).getByText('fired')).toBeInTheDocument()
    expect(within(table).getByText('reminder')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load older' }))
    expect(await within(table).findByText('severity changed')).toBeInTheDocument()
    expect(within(table).getByText('fired')).toBeInTheDocument() // appended, not replaced
    expect(requests.some((a) => a.url.searchParams.get('before') === '3')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()

    requests.length = 0
    await user.selectOptions(screen.getByRole('combobox', { name: 'Server' }), 'sau-index')
    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(requests[0]!.url.searchParams.get('server_id')).toBe('11')
    expect(requests[0]!.url.searchParams.has('before')).toBe(false)
  })
})

describe('Rules', () => {
  test('rules show five columns by default; duration and scope on request', async () => {
    data()
    await show('/alerts/rules')
    const table = await screen.findByRole('table')
    await screen.findByRole('row', { name: /File system full/ })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Rules', 'Fires when …', 'Warning from', 'Critical from', 'Active', 'Actions'])
  })

  test('table in plain text', async () => {
    localStorage.setItem('moni.columns.rules', JSON.stringify(['condition', 'warning', 'critical', 'duration', 'appliesTo', 'active']))
    data()
    await show('/alerts/rules')
    const row = (await screen.findByRole('row', { name: /File system full/ }))
    expect(row).toHaveTextContent('the value of File system usage reaches or exceeds the threshold (per Mount point)')
    expect(row).toHaveTextContent('75 %')
    expect(row).toHaveTextContent('85 %')
    expect(row).toHaveTextContent('5 min')
    expect(row).toHaveTextContent('all servers')
    expect(row).toHaveTextContent('active')
  })

  test('the rule form sends minutes as seconds and only changed fields; 422 appears at the form', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/rules')
    await user.click(await screen.findByRole('button', { name: /Edit.*File system full/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Minimum duration in minutes')).toHaveValue(5)
    await user.clear(within(dialog).getByLabelText('Minimum duration in minutes'))
    await user.type(within(dialog).getByLabelText('Minimum duration in minutes'), '10')
    record('patch', '/alert-rules/1', () => problem(422, 'Warning threshold must come before the critical threshold'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Warning threshold must come before the critical threshold')
    expect(last().body).toEqual({ for_seconds: 600 })
    expect(dialog).toHaveAttribute('open')

    record('patch', '/alert-rules/1', () => HttpResponse.json({ ...ruleFileSystem, for_seconds: 600 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect((await screen.findAllByRole('status')).some((s) => s.textContent === 'Saved.')).toBe(true)
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'))
  })

  test('a response without a change counts as saved; filter and grouping become list and object', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/rules')
    await user.click(await screen.findByRole('button', { name: /Edit.*File system full/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Filter'), 'mountpoint=/var')
    await user.type(within(dialog).getByLabelText('Group by labels'), ', device')
    record('patch', '/alert-rules/1', () => HttpResponse.json(ruleFileSystem))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toEqual({ key_labels: ['mountpoint', 'device'], label_filter: { mountpoint: '/var' } }))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Saved.')).toBe(true))
  })

  test('create: increase with a window in minutes becomes window_seconds, server and active', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/rules')
    await user.click(await screen.findByRole('button', { name: 'Create rule' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('Window in minutes')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Name'), 'Restart loop')
    await user.selectOptions(within(dialog).getByLabelText('Metric'), 'moni_container_restarts')
    await user.selectOptions(within(dialog).getByLabelText('Function'), 'increase')
    await user.type(within(dialog).getByLabelText('Window in minutes'), '10')
    await user.type(within(dialog).getByLabelText('Critical from'), '3')
    await user.selectOptions(within(dialog).getByLabelText('Applies to'), 'sau-index')
    record('post', '/alert-rules', () => HttpResponse.json({ ...ruleFileSystem, id: 9 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toMatchObject({
      name: 'Restart loop', metric: 'moni_container_restarts', func: 'increase', window_seconds: 600, op: '>=', warning: null, critical: 3,
      for_seconds: 0, key_labels: [], label_filter: {}, require_prior_ok: false, notify_missing: false, server_id: 11, enabled: true,
    }))
  })

  test('deleting a rule asks first and names the silent resolution', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/rules')
    await user.click(await screen.findByRole('button', { name: /Delete.*File system full/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Delete rule “File system full”? Open alerts of this rule are resolved without notification.')
    expect(requests.filter((a) => a.method === 'DELETE')).toHaveLength(0)
    record('delete', '/alert-rules/1', () => new HttpResponse(null, { status: 204 }))
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(last().method).toBe('DELETE'))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Rule “File system full” deleted.')).toBe(true))
  })

  test.each([
    ['the next row', [ruleFileSystem, ruleCpu], ruleFileSystem, () => screen.getByRole('row', { name: new RegExp(ruleCpu.name) })],
    ['the previous row after the last one', [ruleFileSystem, ruleCpu], ruleCpu, () => screen.getByRole('row', { name: new RegExp(ruleFileSystem.name) })],
    ['the table region when the list is empty', [ruleCpu], ruleCpu, () => screen.getByRole('region', { name: 'Rules' })],
  ])('after deleting a rule the focus moves to %s', async (_, rules, rule, target) => {
    const d: Data = { rules }
    data(d)
    const user = userEvent.setup()
    await show('/alerts/rules')
    record('delete', `/alert-rules/${rule.id}`, () => { d.rules = rules.filter((r) => r !== rule); return new HttpResponse(null, { status: 204 }) })
    await user.click(await screen.findByRole('button', { name: new RegExp(`Delete.*${rule.name}`) }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('rowheader', { name: rule.name })).not.toBeInTheDocument())
    await waitFor(() => expect(target()).toHaveFocus())
  })

  test('a failed deletion leaves the row as it is and shows the error in the dialog', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/rules')
    record('delete', '/alert-rules/1', () => problem(503, 'Database is busy'))
    await user.click(await screen.findByRole('button', { name: /Delete.*File system full/ }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Database is busy')
    expect(screen.getByRole('rowheader', { name: 'File system full' }).closest('tr')).not.toHaveClass('leave')
  })
})

describe('Channels', () => {
  test('cards show target, reports and secret', async () => {
    data({ channels: [webhookChannel, emailChannel, { ...webhookChannel, id: 7, name: 'open', secret_set: false, min_severity: 'critical' }] })
    await show('/alerts/channels')
    const web = (await screen.findByRole('heading', { level: 2, name: 'ntfy' })).closest('li')!
    expect(web).toHaveTextContent('https://ntfy.sh/…')
    expect(web).toHaveTextContent('Warnings and critical')
    expect(web).toHaveTextContent('Secret set')
    const mail = screen.getByRole('heading', { level: 2, name: 'E-Mail Bereitschaft' }).closest('li')!
    expect(mail).toHaveTextContent('smtp.example.org, 2 recipients')
    expect(mail).toHaveTextContent('Critical only')
    expect(screen.getByRole('heading', { level: 2, name: 'open' }).closest('li')).toHaveTextContent('no secret')
  })

  test('push channels: card names the service and target, the form sends only its own fields', async () => {
    data({ channels: [{ ...webhookChannel, id: 8, name: 'Phone', kind: 'telegram', config: { chat_id: '42' }, url_hint: 'chat 42', secret_set: false }] })
    const user = userEvent.setup()
    await show('/alerts/channels')
    const card = (await screen.findByRole('heading', { level: 2, name: 'Phone' })).closest('li')!
    expect(card).toHaveTextContent('Push via Telegram')
    expect(card).toHaveTextContent('chat 42')
    expect(card).not.toHaveTextContent('no secret')
    await user.click(screen.getByRole('button', { name: 'Create channel' }))
    const dialog = await screen.findByRole('dialog')
    await user.selectOptions(within(dialog).getByLabelText('Type'), 'ntfy')
    await user.type(within(dialog).getByLabelText('Name'), 'ntfy home')
    await user.type(within(dialog).getByLabelText('Topic'), 'moni-x7f3')
    record('post', '/alert-channels', () => HttpResponse.json(webhookChannel, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toBeTruthy())
    expect(last().body).toEqual({ name: 'ntfy home', min_severity: 'warning', enabled: true, server_url: null, topic: 'moni-x7f3', kind: 'ntfy' })
  })

  test('edit channel: an empty password field is not sent', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    const card = (await screen.findByRole('heading', { level: 2, name: 'E-Mail Bereitschaft' })).closest('li')!
    await user.click(within(card).getByRole('button', { name: /edit/i }))
    const dialog = await screen.findByRole('dialog')
    const password = within(dialog).getByLabelText('Password')
    expect(password).toHaveValue('')
    expect(dialog).toHaveTextContent('Leave empty to keep the stored one')
    expect(within(dialog).getByLabelText('Host')).toHaveValue('smtp.example.org')
    expect(within(dialog).getByLabelText('Recipients')).toHaveValue('a@example.org\nb@example.org')
    await user.clear(within(dialog).getByLabelText('Port'))
    await user.type(within(dialog).getByLabelText('Port'), '2525')
    record('patch', '/alert-channels/6', () => HttpResponse.json(emailChannel))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toBeTruthy())
    expect(last().body).toEqual({ port: 2525 }) // only what changed: otherwise the audit also names unchanged fields

    await user.click(within(card).getByRole('button', { name: /edit/i }))
    const secondOne = await screen.findByRole('dialog')
    await user.type(within(secondOne).getByLabelText('Password'), 'new-password')
    await user.click(within(secondOne).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toEqual({ password: 'new-password' }))
  })

  test('channel PATCH sends only changed fields; without a change the request is skipped', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    const card = (await screen.findByRole('heading', { level: 2, name: 'E-Mail Bereitschaft' })).closest('li')!
    record('patch', '/alert-channels/6', () => HttpResponse.json(emailChannel))
    await user.click(within(card).getByRole('button', { name: /edit/i }))
    let dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requests.some((a) => a.method === 'PATCH')).toBe(false)

    await user.click(within(card).getByRole('button', { name: /edit/i }))
    dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'New')
    await user.clear(within(dialog).getByLabelText('User'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toEqual({ name: 'New', username: null }))
  })

  test('create webhook: URL and optional secret; an empty secret is left out', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    await user.click(await screen.findByRole('button', { name: 'Create channel' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Hook')
    await user.type(within(dialog).getByLabelText('URL'), 'https://hook.example.test/x')
    record('post', '/alert-channels', () => HttpResponse.json(webhookChannel, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toEqual({ name: 'Hook', kind: 'webhook', url: 'https://hook.example.test/x', min_severity: 'warning', enabled: true }))
  })

  test('webhook with http:// warns and saves only after explicit confirmation (N6)', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    await user.click(await screen.findByRole('button', { name: 'Create channel' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Hook')
    await user.type(within(dialog).getByLabelText('URL'), 'http://hook.example.test/x')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/plain text/)
    record('post', '/alert-channels', () => HttpResponse.json(webhookChannel, { status: 201 }))
    const previous = requests.length
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(requests.length).toBe(previous)
    await user.click(within(dialog).getByRole('checkbox', { name: /use http:\/\/ anyway/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(last().body).toMatchObject({ url: 'http://hook.example.test/x' }))
  })

  test('test message: ok and error text are announced; 429 shows a wait notice', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    const card = (await screen.findByRole('heading', { level: 2, name: 'ntfy' })).closest('li')!
    const status = within(card).getByRole('status')
    expect(status).toBeEmptyDOMElement()
    const button = within(card).getByRole('button', { name: 'Send test message' })
    record('post', '/alert-channels/5/test', () => HttpResponse.json({ ok: true, error: null }))
    await user.click(button)
    await waitFor(() => expect(status).toHaveTextContent('Test message sent. The recipient accepted it.'))
    record('post', '/alert-channels/5/test', () => HttpResponse.json({ ok: false, error: 'Webhook responds with HTTP 502' }))
    await user.click(button)
    await waitFor(() => expect(status).toHaveTextContent('Webhook responds with HTTP 502'))
    expect(status).not.toHaveTextContent('The recipient accepted it')
    record('post', '/alert-channels/5/test', () => problem(429, 'Too many test attempts, please wait a minute'))
    await user.click(button)
    await waitFor(() => expect(status).toHaveTextContent('Too many tests, please wait a minute.'))
    expect(status).not.toHaveTextContent('Webhook antwortet')
  })

  test('reminder loads, saves minutes and reports the result', async () => {
    data()
    const user = userEvent.setup()
    await show('/alerts/channels')
    const field = await screen.findByLabelText('Remind every … minutes while an alert is open')
    await waitFor(() => expect(field).toHaveValue(240))
    expect(screen.getByText('0 turns reminders off, at most 10080 (7 days).')).toBeInTheDocument()
    await user.clear(field)
    await user.type(field, '60')
    const flap = screen.getByLabelText('Flapping: firings per hour that pause messages')
    expect(flap).toHaveValue(3)
    await user.clear(flap)
    await user.type(flap, '0')
    record('put', '/alert-settings', () => HttpResponse.json({ remind_minutes: 60, flap_firings: 0 }))
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(last().body).toEqual({ remind_minutes: 60, flap_firings: 0 }))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Settings saved.')).toBe(true))
  })
})

describe('load reminder', () => {
  test('an error loading the reminder setting is shown', async () => {
    data()
    server.use(http.get(`${BASE}/alert-settings`, () => problem(500, 'Setting not readable')))
    await show('/alerts/channels')
    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Setting not readable')
  })
})

describe('Viewer', () => {
  test('a viewer sees no channels and no edit buttons', async () => {
    data()
    server.use(http.get(`${BASE}/alert-channels`, () => problem(403, 'Permission denied')))
    await show('/alerts/rules', sessionViewer)
    await screen.findByRole('row', { name: /File system full/ })
    const nav = screen.getByRole('navigation', { name: 'Alert sections' })
    expect(within(nav).queryByRole('link', { name: 'Channels' })).not.toBeInTheDocument()
    expect(within(nav).getAllByRole('link')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: /Edit|Delete|Create rule/ })).not.toBeInTheDocument()
  })

  test('opening the channels directly shows Permission denied without a request', async () => {
    data()
    let polled = false
    server.use(http.get(`${BASE}/alert-channels`, () => { polled = true; return problem(403, 'Permission denied') }))
    await show('/alerts/channels', sessionViewer, 'Permission denied')
    expect(polled).toBe(false)
  })
})

describe('Accessibility', () => {
  test.each([['/alerts'], ['/alerts/history'], ['/alerts/rules'], ['/alerts/channels']])('alert page %s without axe violations', async (path) => {
    data()
    const { container } = await show(path)
    await waitFor(() => expect(document.querySelectorAll('[aria-busy="true"]').length).toBe(0))
    await screen.findAllByText(/./, { selector: 'main *' })
    if (path.endsWith('rules')) await screen.findByRole('row', { name: /CPU high/ })
    if (path.endsWith('channels')) await screen.findByRole('heading', { level: 2, name: 'ntfy' })
    if (path.endsWith('history')) await screen.findAllByRole('row', { name: /sau-index/ })
    expect(await axe(container)).toHaveNoViolations()
  })

  test('dialog with the rule form without axe violations', async () => {
    data()
    const user = userEvent.setup()
    const { container } = await show('/alerts/rules')
    await user.click(await screen.findByRole('button', { name: 'Create rule' }))
    await screen.findByRole('dialog')
    expect(await axe(container)).toHaveNoViolations()
  })
})
