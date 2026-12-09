import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Alarm, Kanal, Regel, Verlaufseintrag } from '../../api/types'
import { alarmSau, alleServer, kanalEmail, kanalWebhook, regelCpu, regelDateisystem, sitzungAdmin, sitzungBetrachter } from '../../test/fixtures'
import { zeigeApp } from '../../test/render'
import { BASIS, problem, server, sitzungAntwort } from '../../test/server'

const eintrag = (id: number, extra: Partial<Verlaufseintrag> = {}): Verlaufseintrag => ({
  id, ts: '2026-11-11T09:14:00Z', rule_id: 1, rule_name: 'Dateisystem voll', server_id: 11, server_name: 'sau-index', labels: { mountpoint: '/var' },
  event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false, ...extra,
})

interface Daten { alarme?: Alarm[]; regeln?: Regel[]; kanaele?: Kanal[]; verlauf?: (url: URL) => { entries: Verlaufseintrag[]; next_before: number | null } }
const anfragen: { methode: string; url: URL; body: unknown }[] = []

function daten(d: Daten = {}) {
  anfragen.length = 0
  server.use(
    http.get(`${BASIS}/servers`, () => HttpResponse.json(alleServer)),
    http.get(`${BASIS}/alerts`, () => HttpResponse.json(d.alarme ?? [alarmSau])),
    http.get(`${BASIS}/alert-rules`, () => HttpResponse.json(d.regeln ?? [regelDateisystem, regelCpu])),
    http.get(`${BASIS}/alert-channels`, () => HttpResponse.json(d.kanaele ?? [kanalWebhook, kanalEmail])),
    http.get(`${BASIS}/alert-settings`, () => HttpResponse.json({ remind_minutes: 240 })),
    http.get(`${BASIS}/alerts/history`, ({ request }) => {
      const url = new URL(request.url)
      anfragen.push({ methode: 'GET', url, body: null })
      return HttpResponse.json(d.verlauf ? d.verlauf(url) : { entries: [eintrag(3), eintrag(2, { event: 'resolved', severity: 'critical', reason: 'Container entfernt' })], next_before: null })
    }),
  )
}
const zeige = async (pfad: string, s = sitzungAdmin, h1 = 'Alerts') => {
  server.use(sitzungAntwort(s))
  const r = zeigeApp(pfad)
  await screen.findByRole('heading', { level: 1, name: h1 })
  return r
}
const aufzeichnen = (methode: 'post' | 'patch' | 'put' | 'delete', pfad: string, antwort: () => Response | Promise<Response>) =>
  server.use(http[methode](`${BASIS}${pfad}`, async ({ request }) => {
    anfragen.push({ methode: request.method, url: new URL(request.url), body: request.method === 'DELETE' ? null : await request.json().catch(() => null) })
    return antwort()
  }))
const letzte = () => anfragen[anfragen.length - 1]!

describe('Bereichsnavigation', () => {
  test('Bereichsnavigation sind Links mit aria-current', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme')
    const nav = screen.getByRole('navigation', { name: 'Alert sections' })
    const offen = within(nav).getByRole('link', { name: /Open/ })
    expect(offen).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'History' })).not.toHaveAttribute('aria-current')
    expect(within(nav).getAllByRole('link')).toHaveLength(4)
    expect(within(nav).queryByRole('tab')).not.toBeInTheDocument()
    await user.click(within(nav).getByRole('link', { name: 'Rules' }))
    await screen.findByRole('heading', { level: 2, name: 'Rules' })
    // die Seite ist neu aufgebaut (Fehlergrenze je Pfad), also die Navigation neu suchen
    expect(within(screen.getByRole('navigation', { name: 'Alert sections' })).getByRole('link', { name: 'Rules' })).toHaveAttribute('aria-current', 'page')
    expect(document.title).toBe('Alert rules – Moni')
  })
})

describe('Open', () => {
  test('Liste mit Schwere, Regel · Server, Klartext-Labels, Wert mit Schwelle und stummem Server', async () => {
    daten({ alarme: [{ ...alarmSau, muted: true }, { ...alarmSau, rule: { id: 2, name: 'CPU hoch' }, server: { id: 10, name: 'pi' }, labels: {}, severity: 'critical', value: 93 }] })
    await zeige('/alarme')
    const zeilen = await screen.findAllByRole('listitem')
    const kritisch = zeilen.find((z) => z.textContent?.includes('CPU hoch'))!
    expect(kritisch).toHaveTextContent('Critical')
    expect(kritisch).toHaveTextContent('CPU hoch · pi')
    const warnung = zeilen.find((z) => z.textContent?.includes('Dateisystem voll'))!
    expect(warnung).toHaveTextContent('Warning')
    expect(warnung).toHaveTextContent('Dateisystem voll · sau-index')
    expect(warnung).toHaveTextContent('Mount point /var')
    await waitFor(() => expect(warnung).toHaveTextContent('81 % (from 75 %)'))
    expect(warnung).toHaveTextContent('for 2 h')
    expect(kritisch).not.toHaveTextContent('muted')
    expect(screen.getByRole('heading', { level: 2, name: '2 open alerts' })).toBeInTheDocument()
  })

  test('ohne Alarme: Leerzustand', async () => {
    daten({ alarme: [] })
    await zeige('/alarme')
    expect(await screen.findByText('No open alerts.')).toBeInTheDocument()
  })
})

describe('History', () => {
  test('Verlauf blättert mit before=next_before und der Serverfilter setzt zurück', async () => {
    daten({ verlauf: (url) => (url.searchParams.get('before') === '3' ? { entries: [eintrag(2, { event: 'changed', reason: 'warning → critical' })], next_before: null } : { entries: [eintrag(4), eintrag(3, { event: 'reminder' })], next_before: 3 }) })
    const user = userEvent.setup()
    await zeige('/alarme/verlauf')
    const tabelle = await screen.findByRole('table')
    await within(tabelle).findAllByRole('row')
    expect(anfragen[0]!.url.searchParams.get('limit')).toBe('50')
    expect(anfragen[0]!.url.searchParams.has('before')).toBe(false)
    expect(within(tabelle).getByRole('columnheader', { name: 'Severity' })).toBeInTheDocument()
    expect(within(tabelle).getByText('fired')).toBeInTheDocument()
    expect(within(tabelle).getByText('reminder')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load older' }))
    expect(await within(tabelle).findByText('severity changed')).toBeInTheDocument()
    expect(within(tabelle).getByText('fired')).toBeInTheDocument() // angehängt, nicht ersetzt
    expect(anfragen.some((a) => a.url.searchParams.get('before') === '3')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()

    anfragen.length = 0
    await user.selectOptions(screen.getByRole('combobox', { name: 'Server' }), 'sau-index')
    await waitFor(() => expect(anfragen.length).toBeGreaterThan(0))
    expect(anfragen[0]!.url.searchParams.get('server_id')).toBe('11')
    expect(anfragen[0]!.url.searchParams.has('before')).toBe(false)
  })
})

describe('Rules', () => {
  test('Tabelle in Klartext', async () => {
    daten()
    await zeige('/alarme/regeln')
    const zeile = (await screen.findByRole('row', { name: /Dateisystem voll/ }))
    expect(zeile).toHaveTextContent('the value of File system usage reaches or exceeds the threshold (per Mount point)')
    expect(zeile).toHaveTextContent('75 %')
    expect(zeile).toHaveTextContent('85 %')
    expect(zeile).toHaveTextContent('5 min')
    expect(zeile).toHaveTextContent('all servers')
    expect(zeile).toHaveTextContent('active')
  })

  test('Regel-Formular sendet Minuten als Sekunden und nur geänderte Felder; 422 erscheint am Formular', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/regeln')
    await user.click(await screen.findByRole('button', { name: /Edit.*Dateisystem voll/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Minimum duration in minutes')).toHaveValue(5)
    await user.clear(within(dialog).getByLabelText('Minimum duration in minutes'))
    await user.type(within(dialog).getByLabelText('Minimum duration in minutes'), '10')
    aufzeichnen('patch', '/alert-rules/1', () => problem(422, 'Warning threshold must come before the critical threshold'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Warning threshold must come before the critical threshold')
    expect(letzte().body).toEqual({ for_seconds: 600 })
    expect(dialog).toHaveAttribute('open')

    aufzeichnen('patch', '/alert-rules/1', () => HttpResponse.json({ ...regelDateisystem, for_seconds: 600 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect((await screen.findAllByRole('status')).some((s) => s.textContent === 'Saved.')).toBe(true)
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'))
  })

  test('Eine Antwort ohne Änderung zählt als Gespeichert; Filter und Gruppierung werden zu Liste und Objekt', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/regeln')
    await user.click(await screen.findByRole('button', { name: /Edit.*Dateisystem voll/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Filter'), 'mountpoint=/var')
    await user.type(within(dialog).getByLabelText('Group by labels'), ', device')
    aufzeichnen('patch', '/alert-rules/1', () => HttpResponse.json(regelDateisystem))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toEqual({ key_labels: ['mountpoint', 'device'], label_filter: { mountpoint: '/var' } }))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Saved.')).toBe(true))
  })

  test('Anlegen: Zunahme mit Fenster in Minuten wird zu window_seconds, Server und Aktiv', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/regeln')
    await user.click(await screen.findByRole('button', { name: 'Create rule' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByLabelText('Window in minutes')).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Name'), 'Neustart-Schleife')
    await user.selectOptions(within(dialog).getByLabelText('Metric'), 'moni_container_restarts')
    await user.selectOptions(within(dialog).getByLabelText('Function'), 'increase')
    await user.type(within(dialog).getByLabelText('Window in minutes'), '10')
    await user.type(within(dialog).getByLabelText('Critical from'), '3')
    await user.selectOptions(within(dialog).getByLabelText('Applies to'), 'sau-index')
    aufzeichnen('post', '/alert-rules', () => HttpResponse.json({ ...regelDateisystem, id: 9 }, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toMatchObject({
      name: 'Neustart-Schleife', metric: 'moni_container_restarts', func: 'increase', window_seconds: 600, op: '>=', warning: null, critical: 3,
      for_seconds: 0, key_labels: [], label_filter: {}, require_prior_ok: false, server_id: 11, enabled: true,
    }))
  })

  test('Regel löschen fragt vorher und nennt die stille Auflösung', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/regeln')
    await user.click(await screen.findByRole('button', { name: /Delete.*Dateisystem voll/ }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Delete rule “Dateisystem voll”? Open alerts of this rule are resolved without notification.')
    expect(anfragen.filter((a) => a.methode === 'DELETE')).toHaveLength(0)
    aufzeichnen('delete', '/alert-rules/1', () => new HttpResponse(null, { status: 204 }))
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(letzte().methode).toBe('DELETE'))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Rule deleted.')).toBe(true))
  })
})

describe('Channels', () => {
  test('Karten zeigen Ziel, Meldet und Geheimnis', async () => {
    daten({ kanaele: [kanalWebhook, kanalEmail, { ...kanalWebhook, id: 7, name: 'open', secret_set: false, min_severity: 'critical' }] })
    await zeige('/alarme/kanaele')
    const web = (await screen.findByRole('heading', { level: 3, name: 'ntfy' })).closest('li')!
    expect(web).toHaveTextContent('https://ntfy.sh/…')
    expect(web).toHaveTextContent('Warnings and critical')
    expect(web).toHaveTextContent('Secret set')
    const mail = screen.getByRole('heading', { level: 3, name: 'E-Mail Bereitschaft' }).closest('li')!
    expect(mail).toHaveTextContent('smtp.example.org, 2 recipients')
    expect(mail).toHaveTextContent('Critical only')
    expect(screen.getByRole('heading', { level: 3, name: 'open' }).closest('li')).toHaveTextContent('no secret')
  })

  test('Kanal bearbeiten: leeres Passwortfeld wird nicht gesendet', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    const karte = (await screen.findByRole('heading', { level: 3, name: 'E-Mail Bereitschaft' })).closest('li')!
    await user.click(within(karte).getByRole('button', { name: /edit/i }))
    const dialog = await screen.findByRole('dialog')
    const passwort = within(dialog).getByLabelText('Password')
    expect(passwort).toHaveValue('')
    expect(dialog).toHaveTextContent('Leave empty to keep the stored one')
    expect(within(dialog).getByLabelText('Host')).toHaveValue('smtp.example.org')
    expect(within(dialog).getByLabelText('Recipients')).toHaveValue('a@example.org\nb@example.org')
    await user.clear(within(dialog).getByLabelText('Port'))
    await user.type(within(dialog).getByLabelText('Port'), '2525')
    aufzeichnen('patch', '/alert-channels/6', () => HttpResponse.json(kanalEmail))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toBeTruthy())
    expect(letzte().body).toEqual({ port: 2525 }) // nur Geändertes: das Audit nennt sonst auch unveränderte Felder

    await user.click(within(karte).getByRole('button', { name: /edit/i }))
    const zweiter = await screen.findByRole('dialog')
    await user.type(within(zweiter).getByLabelText('Password'), 'neues-passwort')
    await user.click(within(zweiter).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toEqual({ password: 'neues-passwort' }))
  })

  test('Kanal-PATCH sendet nur geänderte Felder; ohne Änderung entfällt die Anfrage', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    const karte = (await screen.findByRole('heading', { level: 3, name: 'E-Mail Bereitschaft' })).closest('li')!
    aufzeichnen('patch', '/alert-channels/6', () => HttpResponse.json(kanalEmail))
    await user.click(within(karte).getByRole('button', { name: /edit/i }))
    let dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(anfragen.some((a) => a.methode === 'PATCH')).toBe(false)

    await user.click(within(karte).getByRole('button', { name: /edit/i }))
    dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'Neu')
    await user.clear(within(dialog).getByLabelText('User'))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toEqual({ name: 'Neu', username: null }))
  })

  test('Webhook anlegen: URL und optionales Secret; leeres Secret entfällt', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    await user.click(await screen.findByRole('button', { name: 'Create channel' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Hook')
    await user.type(within(dialog).getByLabelText('URL'), 'https://hook.example.test/x')
    aufzeichnen('post', '/alert-channels', () => HttpResponse.json(kanalWebhook, { status: 201 }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toEqual({ name: 'Hook', kind: 'webhook', url: 'https://hook.example.test/x', min_severity: 'warning', enabled: true }))
  })

  test('Webhook mit http:// warnt und speichert erst nach ausdrücklicher Bestätigung (N6)', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    await user.click(await screen.findByRole('button', { name: 'Create channel' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('Name'), 'Hook')
    await user.type(within(dialog).getByLabelText('URL'), 'http://hook.example.test/x')
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/plain text/)
    aufzeichnen('post', '/alert-channels', () => HttpResponse.json(kanalWebhook, { status: 201 }))
    const vorher = anfragen.length
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(anfragen.length).toBe(vorher)
    await user.click(within(dialog).getByRole('checkbox', { name: /use http:\/\/ anyway/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(letzte().body).toMatchObject({ url: 'http://hook.example.test/x' }))
  })

  test('Testnachricht: ok und Fehlertext werden angesagt; 429 zeigt Wartehinweis', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    const karte = (await screen.findByRole('heading', { level: 3, name: 'ntfy' })).closest('li')!
    const status = within(karte).getByRole('status')
    expect(status).toBeEmptyDOMElement()
    const knopf = within(karte).getByRole('button', { name: 'Send test message' })
    aufzeichnen('post', '/alert-channels/5/test', () => HttpResponse.json({ ok: true, error: null }))
    await user.click(knopf)
    await waitFor(() => expect(status).toHaveTextContent('Test message sent. The recipient accepted it.'))
    aufzeichnen('post', '/alert-channels/5/test', () => HttpResponse.json({ ok: false, error: 'Webhook responds with HTTP 502' }))
    await user.click(knopf)
    await waitFor(() => expect(status).toHaveTextContent('Webhook responds with HTTP 502'))
    expect(status).not.toHaveTextContent('The recipient accepted it')
    aufzeichnen('post', '/alert-channels/5/test', () => problem(429, 'Too many test attempts, please wait a minute'))
    await user.click(knopf)
    await waitFor(() => expect(status).toHaveTextContent('Too many tests, please wait a minute.'))
    expect(status).not.toHaveTextContent('Webhook antwortet')
  })

  test('Erinnerung lädt, speichert Minuten und meldet das Ergebnis', async () => {
    daten()
    const user = userEvent.setup()
    await zeige('/alarme/kanaele')
    const feld = await screen.findByLabelText('Remind every … minutes while an alert is open')
    await waitFor(() => expect(feld).toHaveValue(240))
    expect(screen.getByText('0 turns reminders off, at most 10080 (7 days).')).toBeInTheDocument()
    await user.clear(feld)
    await user.type(feld, '60')
    aufzeichnen('put', '/alert-settings', () => HttpResponse.json({ remind_minutes: 60 }))
    await user.click(screen.getByRole('button', { name: 'Save reminder' }))
    await waitFor(() => expect(letzte().body).toEqual({ remind_minutes: 60 }))
    await waitFor(() => expect(screen.getAllByRole('status').some((s) => s.textContent === 'Reminder saved.')).toBe(true))
  })
})

describe('Erinnerung laden', () => {
  test('Fehler beim Laden der Erinnerungs-Einstellung wird angezeigt', async () => {
    daten()
    server.use(http.get(`${BASIS}/alert-settings`, () => problem(500, 'Setting not readable')))
    await zeige('/alarme/kanaele')
    const hinweis = await screen.findByRole('alert')
    expect(hinweis).toHaveTextContent('Setting not readable')
  })
})

describe('Viewer', () => {
  test('Betrachter sieht keine Kanäle und keine Bearbeiten-Knöpfe', async () => {
    daten()
    server.use(http.get(`${BASIS}/alert-channels`, () => problem(403, 'Permission denied')))
    await zeige('/alarme/regeln', sitzungBetrachter)
    await screen.findByRole('row', { name: /Dateisystem voll/ })
    const nav = screen.getByRole('navigation', { name: 'Alert sections' })
    expect(within(nav).queryByRole('link', { name: 'Channels' })).not.toBeInTheDocument()
    expect(within(nav).getAllByRole('link')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /Edit|Delete|Create rule/ })).not.toBeInTheDocument()
  })

  test('direkter Aufruf der Kanäle zeigt Keine Berechtigung ohne Anfrage', async () => {
    daten()
    let abgefragt = false
    server.use(http.get(`${BASIS}/alert-channels`, () => { abgefragt = true; return problem(403, 'Permission denied') }))
    await zeige('/alarme/kanaele', sitzungBetrachter, 'Permission denied')
    expect(abgefragt).toBe(false)
  })
})

describe('Barrierefreiheit', () => {
  test.each([['/alarme'], ['/alarme/verlauf'], ['/alarme/regeln'], ['/alarme/kanaele']])('Alarmseite %s ohne axe-Verstöße', async (pfad) => {
    daten()
    const { container } = await zeige(pfad)
    await waitFor(() => expect(document.querySelectorAll('[aria-busy="true"]').length).toBe(0))
    await screen.findAllByText(/./, { selector: 'main *' })
    if (pfad.endsWith('regeln')) await screen.findByRole('row', { name: /CPU hoch/ })
    if (pfad.endsWith('kanaele')) await screen.findByRole('heading', { level: 3, name: 'ntfy' })
    if (pfad.endsWith('verlauf')) await screen.findAllByRole('row', { name: /sau-index/ })
    expect(await axe(container)).toHaveNoViolations()
  })

  test('Dialog mit Regel-Formular ohne axe-Verstöße', async () => {
    daten()
    const user = userEvent.setup()
    const { container } = await zeige('/alarme/regeln')
    await user.click(await screen.findByRole('button', { name: 'Create rule' }))
    await screen.findByRole('dialog')
    expect(await axe(container)).toHaveNoViolations()
  })
})
