import { formatWert } from '../../texte/metriken'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test, vi } from 'vitest'
import type { Alarm, Regel, Server, Snapshot, Verlaufseintrag, Verlaufspunkt } from '../../api/typen'
import { alarmSau, regelCpu, serverEins, serverSau, sitzungAdmin, sitzungBetrachter, snapshotSau } from '../../test/fixtures'
import { zeigeApp } from '../../test/render'
import { BASIS, problem, server, sitzungAntwort } from '../../test/server'
import { InfoBox } from './diagrammteile'
import { morgenAcht } from './StummDialog'
import { rate } from './verlaufsdaten'

// Zählt, wie oft ein Diagramm rendert (echtes Diagramm, nur umhüllt).
const renders = vi.hoisted(() => ({ n: 0 }))
vi.mock('./Diagramm', async (original) => {
  const m = await original<typeof import('./Diagramm')>()
  return { ...m, Diagramm: (p: Parameters<typeof m.Diagramm>[0]) => { renders.n++; return m.Diagramm(p) } }
})

const punkte = (...werte: number[]): Verlaufspunkt[] => werte.map((w, i) => [new Date(Date.UTC(2026, 10, 11, 9, i)).toISOString(), w])

interface Daten { fehler?: (metric: string) => boolean; server?: Server; snapshot?: Snapshot | null; regeln?: Regel[]; alarme?: Alarm[]; verlauf?: (metric: string, label: string | null) => Verlaufspunkt[]; serien?: (metric: string) => { labels: Record<string, string>; points: Verlaufspunkt[] }[] | undefined; verlaufseintraege?: Verlaufseintrag[]; verlaufSeite?: (before: string | null) => { entries: Verlaufseintrag[]; next_before: number | null } }
const anfragen: URL[] = []

function daten(d: Daten = {}) {
  anfragen.length = 0
  const s = d.server ?? serverSau
  server.use(
    http.get(`${BASIS}/servers/${s.id}`, () => HttpResponse.json(s)),
    http.get(`${BASIS}/servers/${s.id}/snapshot`, () => (d.snapshot === null ? problem(404, 'No snapshot yet') : HttpResponse.json(d.snapshot ?? snapshotSau))),
    http.get(`${BASIS}/alert-rules`, () => HttpResponse.json(d.regeln ?? [regelCpu])),
    http.get(`${BASIS}/alerts`, () => HttpResponse.json(d.alarme ?? [])),
    http.get(`${BASIS}/alerts/history`, ({ request }) => HttpResponse.json(d.verlaufSeite ? d.verlaufSeite(new URL(request.url).searchParams.get('before')) : { entries: d.verlaufseintraege ?? [], next_before: null })),
    http.get(`${BASIS}/servers/${s.id}/history`, ({ request }) => {
      const u = new URL(request.url)
      anfragen.push(u)
      if (d.fehler?.(u.searchParams.get('metric')!)) return problem(500, 'History broken')
      const eigene = d.serien?.(u.searchParams.get('metric')!)
      if (eigene) return HttpResponse.json({ resolution: 'raw', series: eigene })
      const pts = d.verlauf ? d.verlauf(u.searchParams.get('metric')!, u.searchParams.get('label')) : punkte(20, 60, 100)
      return HttpResponse.json({ resolution: 'raw', series: pts.length ? [{ labels: {}, points: pts }] : [] })
    }),
  )
  return s
}

const zeige = async (d: Daten = {}, sitzung = sitzungAdmin, reiter = '') => {
  const s = daten(d)
  server.use(sitzungAntwort(sitzung))
  const r = zeigeApp(`/server/${s.id}${reiter}`)
  await screen.findByRole('heading', { level: 1, name: new RegExp(`^${s.name}`) }) // der Titel trägt die Statusmarke
  return r
}

describe('rate', () => {
  test('kumulative Bytes ergeben Bytes/s, Zähler-Reset ergibt keine negative Rate', () => {
    expect(rate([[0, 100], [10, 300], [20, 50]])).toEqual([{ ts: 10, bytes_je_s: 20 }, { ts: 20, bytes_je_s: 5 }])
  })
})

describe('History', () => {
  test('Zeitraumwechsel lädt history mit from/to und setzt aria-pressed', async () => {
    const user = userEvent.setup()
    await zeige()
    const knopf = (n: string) => screen.getByRole('button', { name: n })
    await waitFor(() => expect(anfragen.length).toBeGreaterThan(0))
    expect(knopf('24 h')).toHaveAttribute('aria-pressed', 'true')
    anfragen.length = 0
    await user.click(knopf('7 days'))
    expect(knopf('7 days')).toHaveAttribute('aria-pressed', 'true')
    expect(knopf('24 h')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('heading', { level: 2, name: 'History of the last 7 days' })).toBeInTheDocument()
    await waitFor(() => expect(anfragen.length).toBeGreaterThan(0))
    const u = anfragen[0]!
    expect(u.searchParams.get('resolution')).toBe('auto')
    const [von, bis] = [u.searchParams.get('from')!, u.searchParams.get('to')!]
    expect(von).toMatch(/Z$/)
    expect(bis).toMatch(/Z$/)
    expect((Date.parse(bis) - Date.parse(von)) / 86_400_000).toBeCloseTo(7, 3)
  })

  test('Diagramm-Zusammenfassung nennt Durchschnitt, Spitze und Schwelle', async () => {
    await zeige()
    const text = 'avg 60 %, peak 100 %; Warning threshold 75 %, exceeded'
    const figur = (await screen.findByText(text)).closest('figure')!
    expect(within(figur).getByRole('img')).toHaveAttribute('aria-label', expect.stringContaining(text))
    expect(within(figur).getByRole('heading', { level: 3, name: 'CPU' })).toBeInTheDocument()
  })

  test('ohne Regel keine Schwelle; ohne Daten der Hinweis', async () => {
    await zeige({ regeln: [], verlauf: (m) => (m === 'moni_host_cpu_usage_percent' ? punkte(10, 30) : []) })
    expect(await screen.findByText('avg 20 %, peak 30 %')).toBeInTheDocument()
    expect((await screen.findAllByText('No data for this time range.')).length).toBe(2) // RAM, Netzwerk
    expect(screen.queryByRole('heading', { level: 3, name: 'Temperature' })).not.toBeInTheDocument() // ohne Sensor keine leere Kachel
  })

  test('Netzwerk-Diagramm nutzt das Interface mit den meisten empfangenen Bytes, nie lo; gesendet ist eine zweite Reihe', async () => {
    await zeige()
    await waitFor(() => expect(anfragen.some((u) => u.searchParams.get('metric') === 'moni_network_receive_bytes' && u.searchParams.get('label') === 'interface:eth0')).toBe(true))
    expect(anfragen.some((u) => u.searchParams.get('label') === 'interface:lo')).toBe(false)
    expect(anfragen.some((u) => u.searchParams.get('metric') === 'moni_network_transmit_bytes' && u.searchParams.get('label') === 'interface:eth0')).toBe(true)
  })
})

describe('Diagramm-Details', () => {
  test('Spitze stammt aus dem Maximum, Ø aus dem Mittelwert', async () => {
    const stufen: Verlaufspunkt[] = [
      [new Date(Date.UTC(2026, 10, 11, 9, 0)).toISOString(), 10, 40, 70],
      [new Date(Date.UTC(2026, 10, 11, 9, 1)).toISOString(), 20, 60, 90],
    ]
    await zeige({ regeln: [], verlauf: (m) => (m === 'moni_host_cpu_usage_percent' ? stufen : []) })
    expect(await screen.findByText('avg 50 %, peak 90 %')).toBeInTheDocument()
  })

  test('Zusammenfassung bleibt, wenn eine Reihe ausfällt', async () => {
    await zeige({ fehler: (m) => m === 'moni_network_transmit_bytes' })
    const figur = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    expect(await within(figur).findByRole('alert')).toHaveTextContent('History broken')
    expect(figur.textContent).toMatch(/received: avg/)
  })

  test('zeigt den aktuellen Wert groß im Kartenkopf', async () => {
    await zeige({ regeln: [], verlauf: (m) => (m === 'moni_host_cpu_usage_percent' ? punkte(10, 23) : []) })
    const figur = (await screen.findByRole('heading', { level: 3, name: 'CPU' })).closest('figure')!
    expect(await within(figur).findByText('23 %')).toBeInTheDocument()
    expect(within(figur).getByText('avg 16.5 %, peak 23 %')).toBeInTheDocument()
  })

  test('bei mehreren Reihen steht der Name der ersten Reihe beim großen Wert', async () => {
    await zeige()
    const figur = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    expect(await within(figur).findByText('received', { selector: 'p > span' })).toBeInTheDocument()
    const cpu = screen.getByRole('heading', { level: 3, name: 'CPU' }).closest('figure')!
    expect(cpu.querySelector('p > span')).toBeNull()
  })

  test('ohne Daten steht im Kartenkopf "keine Daten", nie NaN', async () => {
    await zeige({ regeln: [], verlauf: () => [] })
    const figur = (await screen.findByRole('heading', { level: 3, name: 'CPU' })).closest('figure')!
    await waitFor(() => expect(figur.textContent).toMatch(/no data/i))
    expect(figur.textContent).not.toMatch(/NaN/)
  })

  test('Legende zeigt das Strichmuster der zweiten Reihe', async () => {
    await zeige()
    const figur = (await screen.findByRole('heading', { level: 3, name: /Network/ })).closest('figure')!
    const eintraege = await within(figur).findAllByRole('listitem')
    expect(eintraege.map((e) => e.textContent)).toEqual(['received', 'sent'])
    expect(eintraege.map((e) => e.querySelector('line')!.getAttribute('stroke-dasharray'))).toEqual([null, '6 4'])
  })
})

describe('InfoBox', () => {
  test('zeigt Uhrzeit, je Reihe Marke, Name und Wert; Lücken entfallen', () => {
    const payload = [{ dataKey: 'l0', name: 'received', value: 5 }, { dataKey: 'l1', name: 'sent', value: 7 }, { dataKey: 'l2', name: 'Gap', value: undefined }]
    const { container } = render(<InfoBox active label={new Date(2026, 10, 11, 9, 5).getTime()} payload={payload as never} format={(w, i) => `${w} B/s #${i}`} />)
    const zeilen = [...container.querySelectorAll('p')].map((p) => p.textContent)
    expect(zeilen).toEqual(['11/11/26, 9:05 AM', 'received5 B/s #0', 'sent7 B/s #1'])
    expect([...container.querySelectorAll('line')].map((l) => l.getAttribute('stroke-dasharray'))).toEqual([null, '6 4'])
    expect(container.textContent).not.toMatch(/NaN/)
  })
})

describe('Schwellenlinie (P6-R10)', () => {
  const regel = (extra: Partial<Regel>): Regel => ({ ...regelCpu, ...extra })
  const zusammenfassung = () => screen.findByText(/^avg 60 %/)

  test('label_filter, der nicht zur Reihe passt, überspringt die Regel', async () => {
    await zeige({ regeln: [regel({ label_filter: { mountpoint: '/' } })] })
    expect((await zusammenfassung()).textContent).toBe('avg 60 %, peak 100 %')
  })

  test('nur func "value": increase-Regeln ergeben keine Linie', async () => {
    await zeige({ regeln: [regel({ func: 'increase', window_seconds: 60 })] })
    expect((await zusammenfassung()).textContent).toBe('avg 60 %, peak 100 %')
  })

  test('ohne Warnschwelle heißt die Linie "Kritische Schwelle"', async () => {
    await zeige({ regeln: [regel({ warning: null, critical: 90 })] })
    expect((await zusammenfassung()).textContent).toBe('avg 60 %, peak 100 %; Critical threshold 90 %, exceeded')
  })
})

describe('morgenAcht', () => {
  const lokalZeit = (h: number, m: number) => new Date(2026, 10, 11, h, m).getTime()
  test.each([
    ['kurz nach Mitternacht: heute 08:00', lokalZeit(0, 30), new Date(2026, 10, 11, 8).getTime()],
    ['07:59: heute 08:00', lokalZeit(7, 59), new Date(2026, 10, 11, 8).getTime()],
    ['genau 08:00: morgen 08:00', lokalZeit(8, 0), new Date(2026, 10, 12, 8).getTime()],
    ['23:59: morgen 08:00', lokalZeit(23, 59), new Date(2026, 10, 12, 8).getTime()],
  ])('%s', (_n, jetzt, erwartet) => { expect(morgenAcht(jetzt)).toBe(erwartet) })
})

describe('ungültige id', () => {
  test('zeigt "Server nicht gefunden" ohne Anfrage an /servers/…', async () => {
    const urls: string[] = []
    const merke = ({ request }: { request: Request }) => { urls.push(new URL(request.url).pathname) }
    server.events.on('request:start', merke)
    server.use(sitzungAntwort(sitzungAdmin))
    zeigeApp('/server/abc')
    expect(await screen.findByText('Server not found.')).toBeInTheDocument()
    server.events.removeListener('request:start', merke)
    expect(urls.filter((u) => u.includes('/servers/'))).toEqual([])
  })
})

describe('Serverdetail', () => {
  test('Kopf mit Brotkrumen, Status, dringendstem Problem und Metadaten', async () => {
    await zeige({ server: { ...serverSau, cert_not_after: '2027-02-08T00:00:00Z' }, alarme: [alarmSau], regeln: [{ ...regelCpu, id: 1, metric: 'moni_filesystem_usage_percent', name: 'Dateisystem voll' }] })
    expect(screen.getByRole('navigation', { name: 'Breadcrumbs' })).toHaveTextContent('Overview/sau-index')
    expect(screen.getByText('sau-index', { selector: '[aria-current="page"]' })).toBeInTheDocument()
    expect(await screen.findByText(/Dateisystem voll \(Mount point \/var\)/)).toBeInTheDocument()
    expect(screen.getByText('Warning')).toBeInTheDocument()
    expect(screen.getByText(/Agent 2\.0\.0/)).toBeInTheDocument()
    expect(screen.getByText(/certificate valid until/)).toBeInTheDocument()
  })

  test('Sekundentakt aktualisiert die Altersangabe, Diagramme rendern dabei nicht neu', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await zeige()
      await screen.findAllByText('avg 60 %, peak 100 %; Warning threshold 75 %, exceeded')
      const alter = () => screen.getByText(/last seen .* ago/).textContent
      const vorher = alter()
      const n = renders.n
      for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(1000))
      expect(alter()).not.toBe(vorher)
      expect(renders.n).toBe(n)
    } finally {
      vi.useRealTimers()
    }
  })

  test('Fehler des Managers bei vorhandenen Daten zeigt den Hinweis der Übersicht und behält die Seite', async () => {
    await zeige()
    const s = serverSau
    expect(screen.queryByText('Manager unreachable, retrying in 15 s')).not.toBeInTheDocument()
    server.use(http.get(`${BASIS}/servers/${s.id}`, () => problem(502, 'weg')))
    act(() => { window.dispatchEvent(new Event('visibilitychange')) }) // Rückkehr zum Tab löst den Abruf aus
    expect(await screen.findByText('Manager unreachable, retrying in 15 s')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: new RegExp(`^${s.name}`) })).toBeInTheDocument()
  })

  test('Kennzahlen als dl, Tabellen mit Zeilenkopf und scrollbarem Bereich', async () => {
    await zeige()
    const dl = (await screen.findByText('CPU', { selector: 'dt' })).closest('dl')!
    expect(within(dl).getByText('41 %')).toBeInTheDocument()
    expect(within(dl).getByText('/var')).toBeInTheDocument()
    const cont = screen.getByRole('region', { name: 'Containers' })
    const zeile = within(cont).getByRole('rowheader', { name: 'photoprism' }).closest('tr')!
    expect(zeile).toHaveTextContent('healthy')
    expect(zeile).toHaveTextContent('512.0 MB')
  })

  test('Dateisysteme und Netzwerk als Tabellen mit Zeilenkopf und scrollbarem Bereich', async () => {
    const user = userEvent.setup()
    await zeige()
    await user.click(screen.getByRole('link', { name: 'File systems' }))
    const region = await screen.findByRole('region', { name: 'File systems' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(within(region).getByRole('rowheader', { name: '/var' })).toBeInTheDocument()
    expect(within(region).getAllByRole('columnheader').length).toBe(5)
    await user.click(screen.getByRole('link', { name: 'Network' }))
    const netz = await screen.findByRole('region', { name: 'Network' })
    expect(within(netz).getByRole('rowheader', { name: 'eth0' })).toBeInTheDocument()
  })

  test('Snapshot ohne Temperatur und Docker zeigt "nicht verfügbar", keine leere Tabelle ohne Hinweis', async () => {
    await zeige({ snapshot: { timestamp: snapshotSau.timestamp, host: { cpu: { usage_percent: 5 } } } })
    expect(await screen.findAllByText('not available')).not.toHaveLength(0)
    expect(screen.getByText('Temperature', { selector: 'dt' }).nextElementSibling).toHaveTextContent('not available')
    expect(screen.getByText('Docker is not available on this server.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Containers' })).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('link', { name: 'File systems' }))
    expect(await screen.findByText('No file systems reported.')).toBeInTheDocument()
  })

  test('ohne Snapshot (404) bleibt die Seite benutzbar', async () => {
    await zeige({ snapshot: null })
    expect((await screen.findAllByText('not available')).length).toBeGreaterThan(0)
  })

  test('Kopplungsfehler zeigt den Hinweis auf pair reset', async () => {
    await zeige({ server: { ...serverSau, status: 'error', security: 'mtls', last_error: 'Zertifikat abgelehnt' } })
    expect(await screen.findByText(/Zertifikat abgelehnt/)).toBeInTheDocument()
    expect(screen.getByText('python -m moni.cli pair reset')).toBeInTheDocument()
    expect(screen.getByText(/Reset the agent with/)).toBeInTheDocument()
  })

  test('last_error erscheint einmal', async () => {
    await zeige({ server: { ...serverSau, status: 'error', security: 'mtls', last_error: 'Zertifikat abgelehnt' } })
    await screen.findByText(/Zertifikat abgelehnt/)
    expect(screen.getAllByText(/Zertifikat abgelehnt/)).toHaveLength(1)
  })

  test('Token-Server mit Fehler bekommt den Hinweis nicht', async () => {
    await zeige({ server: { ...serverSau, status: 'error', security: 'token', last_error: 'Timeout' } })
    expect(await screen.findByText(/Timeout/)).toBeInTheDocument()
    expect(screen.queryByText(/pair reset/)).not.toBeInTheDocument()
  })

  test('Betrachter sieht keine Aktionen', async () => {
    await zeige({}, sitzungBetrachter)
    expect(screen.queryByRole('button', { name: /Mute|Unmute|Disable|Enable/ })).not.toBeInTheDocument()
  })

  test('Containerverlauf klappt per Knopf auf, aria-expanded wechselt, Abfrage mit label=name:…', async () => {
    const user = userEvent.setup()
    await zeige()
    const knopf = await screen.findByRole('button', { name: 'History of photoprism' })
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(anfragen.some((u) => u.searchParams.get('label') === 'name:photoprism')).toBe(false)
    await user.click(knopf)
    expect(knopf).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(knopf.getAttribute('aria-controls')!)).toHaveTextContent('photoprism/photoprism:latest')
    await waitFor(() => expect(anfragen.some((u) => u.searchParams.get('metric') === 'moni_container_cpu_usage_percent' && u.searchParams.get('label') === 'name:photoprism')).toBe(true))
    expect(anfragen.some((u) => u.searchParams.get('metric') === 'moni_container_memory_usage_bytes' && u.searchParams.get('label') === 'name:photoprism')).toBe(true)
    await user.click(knopf)
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById(knopf.getAttribute('aria-controls')!)).toBeNull()
  })

  test('Serverdetail ohne axe-Verstöße', async () => {
    const user = userEvent.setup()
    const { container } = await zeige({ alarme: [alarmSau] })
    await user.click(await screen.findByRole('button', { name: 'History of photoprism' }))
    await screen.findAllByText(/avg/)
    expect(await axe(container)).toHaveNoViolations()
  })
})

const viele = (n: number): Snapshot => ({
  ...snapshotSau,
  containers: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name: `dienst-${i}`, image: 'x:1', status: 'running', health: 'none', cpu_percent: 1, memory_usage_bytes: 1024, restart_count: 0, uptime_seconds: 60 })),
})

describe('Reiter', () => {
  test('Reiter sind Links mit aria-current und behalten den Zeitraum', async () => {
    const user = userEvent.setup()
    await zeige()
    const reiter = screen.getByRole('navigation', { name: 'Server sections' })
    const netz = within(reiter).getByRole('link', { name: 'Network' })
    expect(within(reiter).getByRole('link', { name: 'Summary' })).toHaveAttribute('aria-current', 'page')
    expect(within(reiter).getByRole('link', { name: /Containers/ })).toHaveTextContent('2')
    await user.click(await screen.findByRole('button', { name: '7 days' })) // der Überblick lädt als eigener Chunk nach
    await user.click(netz)
    await waitFor(() => expect(netz).toHaveAttribute('aria-current', 'page'))
    expect(netz).toHaveFocus() // Reiterwechsel nimmt den Fokus nicht mit zur Überschrift
    expect(within(reiter).getByRole('link', { name: 'Summary' })).not.toHaveAttribute('aria-current')
    expect(await screen.findByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(reiter).getByRole('link', { name: 'Summary' }))
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
  })

  test('Zeitraum steht in der Kopfzeile und gilt für alle Reiter', async () => {
    const user = userEvent.setup()
    await zeige()
    const gruppe = () => screen.getAllByRole('group', { name: 'Time range' })
    expect(within(screen.getByRole('heading', { level: 1 }).closest('header')!).getByRole('group', { name: 'Time range' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: '7 days' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Server sections' })).getByRole('link', { name: 'Network' }))
    expect(await screen.findByRole('region', { name: /Network/ })).toBeInTheDocument()
    expect(gruppe()).toHaveLength(1)
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true')
  })

  test.each(['/dateisysteme', '/alarme'])('auf %s gibt es keinen Zeitraum', async (reiter) => {
    await zeige({}, sitzungAdmin, reiter)
    expect(screen.queryByRole('group', { name: 'Time range' })).not.toBeInTheDocument()
  })

  test('Direktaufruf /server/1/dateisysteme zeigt nur die Dateisysteme', async () => {
    await zeige({}, sitzungAdmin, '/dateisysteme')
    expect(await screen.findByRole('region', { name: 'File systems' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Containers' })).not.toBeInTheDocument()
    expect(screen.queryByText('CPU', { selector: 'dt' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: /^History of the/ })).not.toBeInTheDocument()
  })

  test('Überblick zeigt höchstens 5 Container und verlinkt auf alle', async () => {
    await zeige({ snapshot: viele(7) })
    const cont = await screen.findByRole('region', { name: 'Containers' })
    expect(within(cont).getAllByRole('rowheader')).toHaveLength(5)
    expect(screen.getByRole('link', { name: 'View all 7' })).toHaveAttribute('href', `/server/${serverSau.id}/container`)
  })

  test('Container-Reiter zeigt alle Container', async () => {
    await zeige({ snapshot: viele(7) }, sitzungAdmin, '/container')
    const cont = await screen.findByRole('region', { name: 'Containers' })
    expect(within(cont).getAllByRole('rowheader')).toHaveLength(7)
    expect(screen.queryByRole('link', { name: /View all \d+/ })).not.toBeInTheDocument()
  })

  test('Container-Reiter nennt den Zeitraum der Verläufe in Worten', async () => {
    await zeige({ snapshot: viele(2) }, sitzungAdmin, '/container')
    expect(await screen.findByText('History of the last 24 hours')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '7 days' }))
    expect(screen.getByText('History of the last 7 days')).toBeInTheDocument()
  })

  test('Unbekannter Server auch im Reiter: /server/999/netzwerk', async () => {
    server.use(sitzungAntwort(sitzungAdmin), http.get(`${BASIS}/servers/999`, () => problem(404, 'weg')))
    zeigeApp('/server/999/netzwerk')
    expect(await screen.findByText('Server not found.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Network' })).not.toBeInTheDocument()
  })

  test('Alarme-Reiter zeigt nur Alarme dieses Servers', async () => {
    const fremd: Alarm = { ...alarmSau, rule: { id: 5, name: 'Fremder Alarm' }, server: { id: 12, name: 'nas' } }
    const eintrag = (id: number, server_id: number, rule_name: string): Verlaufseintrag => ({ id, ts: new Date().toISOString(), rule_id: 1, rule_name, server_id, server_name: 'x', labels: {}, event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false })
    await zeige({ alarme: [alarmSau, fremd], verlaufseintraege: [eintrag(1, serverSau.id, 'Eigenes Ereignis')] }, sitzungAdmin, '/alarme')
    expect(await screen.findByRole('heading', { level: 2, name: '1 open alert' })).toBeInTheDocument()
    expect(screen.getAllByText('Dateisystem voll').length).toBeGreaterThan(0)
    expect(screen.queryByText('Fremder Alarm')).not.toBeInTheDocument()
    expect(await screen.findByText('Eigenes Ereignis')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'All alerts' })).toHaveAttribute('href', '/alarme')
  })
})

describe('Alarme-Reiter Verlauf', () => {
  test('Ältere laden holt die nächste Seite', async () => {
    const user = userEvent.setup()
    const eintrag = (id: number, rule_name: string): Verlaufseintrag => ({ id, ts: new Date().toISOString(), rule_id: 1, rule_name, server_id: serverSau.id, server_name: 'x', labels: {}, event: 'firing', severity: 'warning', value: 81, threshold: 75, reason: null, muted: false })
    await zeige({ verlaufSeite: (before) => (before ? { entries: [eintrag(1, 'Zweite Seite')], next_before: null } : { entries: [eintrag(2, 'Erste Seite')], next_before: 2 }) }, sitzungAdmin, '/alarme')
    await user.click(await screen.findByRole('button', { name: 'Load older' }))
    expect(await screen.findByText('Zweite Seite')).toBeInTheDocument()
    expect(screen.getByText('Erste Seite')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument()
  })
})

describe('Stummschalten und Deaktivieren', () => {
  const stumm = (antwort?: () => Response | Promise<Response>) => {
    const body: { until: string }[] = []
    server.use(http.put(`${BASIS}/servers/${serverSau.id}/mute`, async ({ request }) => {
      body.push((await request.json()) as { until: string })
      return antwort ? antwort() : HttpResponse.json(serverSau)
    }))
    return body
  }

  test('Stummschalten sendet ISO mit Z, höchstens 30 Tage; Fehler 422 erscheint im Dialog', async () => {
    const user = userEvent.setup()
    const body = stumm()
    await zeige()
    await user.click(screen.getByRole('button', { name: 'Mute …' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mute server' })

    // zu weit in der Zukunft: Meldung am Feld, keine Anfrage
    await user.click(within(dialog).getByRole('radio', { name: 'Custom time' }))
    const feld = within(dialog).getByLabelText('Time')
    await user.type(feld, '2099-01-01T08:00')
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    expect(await within(dialog).findByText('Choose at most 30 days ahead.')).toBeInTheDocument()
    expect(feld).toHaveAttribute('aria-invalid', 'true')
    expect(body).toHaveLength(0)

    // 422 der API erscheint unverändert im Dialog
    server.use(http.put(`${BASIS}/servers/${serverSau.id}/mute`, () => problem(422, 'Mute must be in the future and last at most 30 days')))
    await user.click(within(dialog).getByRole('radio', { name: '4 h' }))
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    expect(await within(dialog).findByText(/last at most 30 days/)).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  test('1 Std. schickt UTC mit Z und schließt den Dialog', async () => {
    const user = userEvent.setup()
    const body = stumm()
    await zeige()
    const vor = Date.now()
    await user.click(screen.getByRole('button', { name: 'Mute …' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('radio', { name: '1 h' }))
    await user.click(within(dialog).getByRole('button', { name: 'Mute' }))
    await waitFor(() => expect(body).toHaveLength(1))
    expect(body[0]!.until).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/)
    expect(Date.parse(body[0]!.until) - vor).toBeGreaterThan(3_590_000)
    expect(Date.parse(body[0]!.until) - vor).toBeLessThan(3_620_000)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText(/muted until/)).toBeInTheDocument()
  })

  test('Dialog: Esc schließt und Fokus kehrt zum Knopf zurück', async () => {
    const user = userEvent.setup()
    await zeige()
    const knopf = screen.getByRole('button', { name: 'Mute …' })
    await user.click(knopf)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(knopf).toHaveFocus()
    await user.click(knopf)
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(knopf).toHaveFocus()
  })

  test('stummer Server: Stummschaltung aufheben per DELETE', async () => {
    const user = userEvent.setup()
    let gerufen = false
    server.use(http.delete(`${BASIS}/servers/${serverSau.id}/mute`, () => { gerufen = true; return new HttpResponse(null, { status: 204 }) }))
    await zeige({ server: { ...serverSau, muted_until: new Date(Date.now() + 3600_000).toISOString() } })
    expect(screen.queryByRole('button', { name: 'Mute …' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unmute' }))
    await waitFor(() => expect(gerufen).toBe(true))
    expect(await screen.findByText('Unmuted.')).toBeInTheDocument()
  })

  test('Deaktivieren fragt nach und sendet PATCH {enabled:false}; Aktivieren sofort', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    server.use(http.patch(`${BASIS}/servers/${serverEins.id}`, async ({ request }) => { patches.push(await request.json()); return HttpResponse.json(serverEins) }))
    await zeige({ server: serverEins })
    await user.click(screen.getByRole('button', { name: 'Disable' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disable server' })
    expect(dialog).toHaveTextContent('will no longer be polled')
    expect(patches).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Disable' }))
    await waitFor(() => expect(patches).toEqual([{ enabled: false }]))
  })

  test('deaktivierter Server bietet Aktivieren an', async () => {
    const user = userEvent.setup()
    const patches: unknown[] = []
    server.use(http.patch(`${BASIS}/servers/${serverEins.id}`, async ({ request }) => { patches.push(await request.json()); return HttpResponse.json(serverEins) }))
    await zeige({ server: { ...serverEins, enabled: false } })
    await user.click(screen.getByRole('button', { name: 'Enable' }))
    await waitFor(() => expect(patches).toEqual([{ enabled: true }]))
  })
})

describe('Netzwerk-Reiter', () => {
  const zeitpunkte = (...werte: number[]): Verlaufspunkt[] => werte.map((w, i) => [new Date(Date.UTC(2026, 10, 11, 9, 0, i * 15)).toISOString(), w])
  const leer = () => [] as { labels: Record<string, string>; points: Verlaufspunkt[] }[]
  const eth0 = (...werte: number[]) => [{ labels: { interface: 'eth0' }, points: zeitpunkte(...werte) }]
  const zeileVon = (name: string) => within(screen.getByRole('region', { name: 'Network' })).getByRole('rowheader', { name }).closest('tr')!
  const zellen = (zeile: HTMLElement) => within(zeile).getAllByRole('cell').map((z) => z.textContent)
  const netz = (d: Daten = {}) => zeige(d, sitzungAdmin, '/netzwerk')

  test('Netzwerk-Reiter zeigt Pakete, Fehler und Verwerfungen je Schnittstelle', async () => {
    await netz({ serien: (m) => (m === 'moni_network_receive_errors' ? eth0(0, 4) : m === 'moni_network_transmit_errors' ? eth0(0, 1) : m === 'moni_network_receive_packets' ? eth0(0, 1500) : m === 'moni_network_transmit_packets' ? eth0(0, 750) : leer()) })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(zellen(zeileVon('eth0'))[3]).toBe('5'))
    expect(zellen(zeileVon('eth0'))[2]).toBe('150')
    expect(zellen(zeileVon('eth0'))[4]).toBe('not available')
    expect(screen.getByRole('heading', { level: 3, name: 'Errors and dropped packets · eth0' })).toBeInTheDocument()
  })

  test('Fehlerraten im Diagramm je Minute', async () => {
    const mitRate = [{ labels: { interface: 'eth0' }, points: [[new Date(Date.UTC(2026, 10, 11, 9, 0, 0)).toISOString(), 0], [new Date(Date.UTC(2026, 10, 11, 9, 5, 0)).toISOString(), 10]] as Verlaufspunkt[] }]
    await netz({ serien: (m) => (m === 'moni_network_receive_errors' ? mitRate : leer()) })
    const bild = await screen.findByRole('img', { name: /Errors and dropped packets/ })
    expect(bild.getAttribute('aria-label')).toContain(`${formatWert('moni_network_receive_errors', 2)}/min`)
  })

  test('Fehler-Zähler mit Rückfall zählt den neuen Stand', async () => {
    await netz({ serien: (m) => (m === 'moni_network_receive_errors' ? eth0(100, 3) : m === 'moni_network_transmit_errors' ? eth0(0, 0) : leer()) })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(zellen(zeileVon('eth0'))[3]).toBe('3'))
  })

  test('TCP-Tabelle mit Host und Containern', async () => {
    const snapshot: Snapshot = { ...snapshotSau, host: { ...snapshotSau.host, tcp: { established: 12, listen: 5, time_wait: 3, close_wait: 0, other: 1 } }, containers: [{ id: 'w', name: 'web', status: 'running', tcp: { established: 7, listen: 2, time_wait: 0, close_wait: 1, other: 0 } }, { id: 'r', name: 'redis', status: 'exited', tcp: null }] }
    await netz({ snapshot })
    const tcp = await screen.findByRole('region', { name: 'TCP connections' })
    const z = (n: string) => within(within(tcp).getByRole('rowheader', { name: n }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent)
    expect(z('Host')).toEqual(['12', '5', '3', '0', '1'])
    expect(z('web')).toEqual(['7', '2', '0', '1', '0'])
    expect(within(tcp).queryByRole('rowheader', { name: 'redis' })).not.toBeInTheDocument()
  })

  test('Verkehr je Container aus dem Verlauf', async () => {
    const snapshot: Snapshot = { ...snapshotSau, containers: [{ id: 'w', name: 'web', status: 'running' }, { id: 'd', name: 'db', status: 'running' }] }
    await netz({ snapshot, serien: (m) => (m === 'moni_container_network_receive_bytes' ? [{ labels: { name: 'web' }, points: zeitpunkte(0, 1500) }] : undefined) })
    const reg = await screen.findByRole('region', { name: 'Traffic per container' })
    await waitFor(() => expect(within(within(reg).getByRole('rowheader', { name: 'web' }).closest('tr')!).getAllByRole('cell')[0]).toHaveTextContent('100 B/s'))
    expect(within(within(reg).getByRole('rowheader', { name: 'db' }).closest('tr')!).getAllByRole('cell')[0]).toHaveTextContent('not available')
  })

  test('Agent 2.1: Netzwerk-Reiter ohne neue Felder', async () => {
    await netz({ serien: leer })
    await screen.findByRole('region', { name: 'Network' })
    await waitFor(() => expect(zellen(zeileVon('eth0')).slice(0, 5)).toEqual(Array(5).fill('not available')))
    expect(zellen(zeileVon('eth0'))[5]).toBe('5.6 GB')
    expect(screen.getByText('No connection data. The agent provides it from version 2.2.')).toBeInTheDocument()
    expect(screen.getByText('No history per container yet.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 3, name: /Errors and dropped/ })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('NaN')
  })

  test('Netzwerk-Reiter ohne axe-Verstöße', async () => {
    const snapshot: Snapshot = { ...snapshotSau, host: { ...snapshotSau.host, tcp: { established: 1, listen: 1, time_wait: 0, close_wait: 0, other: 0 } } }
    const { container } = await netz({ snapshot, serien: (m) => (m.startsWith('moni_network_') ? eth0(0, 5) : leer()) })
    await screen.findByRole('region', { name: 'TCP connections' })
    expect(await axe(container)).toHaveNoViolations()
  })
})
