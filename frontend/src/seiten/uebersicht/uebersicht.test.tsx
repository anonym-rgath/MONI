import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import type { Alarm, Server } from '../../api/typen'
import { alarmSau, alleServer, serverEins, regelDateisystem, serverPi, serverVps, sitzungAdmin, sitzungBetrachter } from '../../test/fixtures'
import { mockMatchMedia } from '../../test/matchMedia'
import { zeigeApp } from '../../test/render'
import { BASIS, problem, server, sitzungAntwort } from '../../test/server'
import { formatWert } from '../../texte/metriken'
import { dringlichkeit, sortiere } from './dringlichkeit'

const daten = (servers: Server[] = alleServer, alarme: Alarm[] = [alarmSau]) => {
  server.use(
    http.get(`${BASIS}/servers`, () => HttpResponse.json(servers)),
    http.get(`${BASIS}/alerts`, () => HttpResponse.json(alarme)),
    http.get(`${BASIS}/alert-rules`, () => HttpResponse.json([regelDateisystem])),
    http.get(`${BASIS}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: VERLAUF }] })),
  )
}
const VERLAUF = [10, 20, 30].map((v, i) => [new Date(Date.now() - (3 - i) * 60_000).toISOString(), v])
// Tabellenzeile eines Servers über den Namenslink
const zeileVon = async (name: string) => (await within(screen.getByRole('main')).findByRole('link', { name: new RegExp(`^${name} `) })).closest('tr')!
const karte = (label: string) => screen.getByText(label, { selector: 'dt' }).closest('div')!
const zeige = async (s = sitzungAdmin) => {
  server.use(sitzungAntwort(s))
  const r = zeigeApp('/')
  await screen.findByRole('heading', { level: 1, name: 'Übersicht' })
  return r
}

describe('Dringlichkeit', () => {
  test('Sortierung nach Dringlichkeit', () => {
    expect(sortiere([...alleServer].reverse(), [alarmSau]).map((s) => s.name)).toEqual(['vps-backup', 'sau-index', 'pi', 'nas'])
  })

  test('Reihenfolge: Fehler < kritisch < Warnung < OK < stumm < deaktiviert', () => {
    const kritisch: Alarm = { ...alarmSau, severity: 'critical' }
    const fehler = { ...serverPi, status: 'error' as const }
    const stumm = { ...serverPi, muted_until: new Date(Date.now() + 60_000).toISOString() }
    const aus = { ...serverPi, enabled: false }
    const wert = [dringlichkeit(fehler, []), dringlichkeit(serverPi, [kritisch, alarmSau].map((a) => ({ ...a, server: { id: serverPi.id, name: 'pi' } }))),
      dringlichkeit(serverPi, [{ ...alarmSau, server: { id: serverPi.id, name: 'pi' } }]), dringlichkeit(serverPi, []), dringlichkeit(stumm, []), dringlichkeit(aus, [])]
    expect(wert).toEqual([...wert].sort((a, b) => a - b))
    expect(new Set(wert).size).toBe(6)
  })

  test('ein wartender Alarm (pending) zählt nicht', () => {
    expect(dringlichkeit(serverPi, [{ ...alarmSau, server: { id: serverPi.id, name: 'pi' }, state: 'pending' }])).toBe(dringlichkeit(serverPi, []))
  })
})

const regel = (id: number, metric: string, extra = {}) => ({ ...regelDateisystem, id, name: `Regel ${id}`, metric, ...extra })
const alarm = (id: number, extra: Partial<Alarm>): Alarm => ({ ...alarmSau, rule: { id, name: `Regel ${id}` }, ...extra })
const MIT_REGELN = (regeln: unknown[]) => server.use(http.get(`${BASIS}/alert-rules`, () => HttpResponse.json(regeln)))

describe('Alarmzeilen in Klartext', () => {
  const zeigeZeile = async (a: Alarm, regeln: unknown[], s: Server = serverPi) => {
    daten([{ ...s, id: a.server.id }], [a])
    MIT_REGELN(regeln)
    await zeige()
    const li = (await within(await screen.findByRole('main')).findAllByRole('listitem')).find((x) => x.textContent?.includes('Kritisch') || x.textContent?.includes('Warnung'))!
    // Regeln laden nach den Servern; kurz warten, bis die Zeile endgültig steht
    await waitFor(() => expect(li.textContent).toMatch(/Regel \d|nicht erreichbar|gestoppt|Healthcheck/))
    return li
  }

  test('Server-up-Alarm eines unbekannten Servers heißt "nicht erreichbar", nie "0 (Schwelle 1)"', async () => {
    const li = await zeigeZeile(alarm(2, { severity: 'critical', value: 0, labels: {}, server: { id: 10, name: 'pi' } }),
      [regel(2, 'moni_server_up', { warning: null, critical: 1, op: '<' })], { ...serverPi, status: 'unknown' })
    expect(li).toHaveTextContent('Server: nicht erreichbar (Regel Regel 2)')
    expect(li).not.toHaveTextContent('Schwelle')
  })

  test('Container-Alarm mit Label name nennt den Container und den Zustand', async () => {
    const li = await zeigeZeile(alarm(3, { severity: 'critical', value: 0, labels: { name: 'photoprism' } }), [regel(3, 'moni_container_up')])
    expect(li).toHaveTextContent('Container photoprism: gestoppt')
  })

  test('Bytes werden mit Einheit gezeigt', async () => {
    const li = await zeigeZeile(alarm(4, { value: 2147483648, labels: {} }), [regel(4, 'moni_host_memory_used_bytes', { warning: 1073741824 })])
    expect(li).toHaveTextContent('Regel 4: 2,0 GB (Schwelle 1,0 GB)')
  })

  test('Wert null und fehlende Regel bleiben lesbar', async () => {
    const li = await zeigeZeile(alarm(5, { value: null, labels: {} }), [])
    expect(li).toHaveTextContent('Regel 5: keine Daten')
    expect(li).not.toHaveTextContent(/NaN|null|Schwelle/)
  })

  test('stummer Server mit firing-Alarm bleibt in der Liste und zeigt die Stummschaltung', async () => {
    const stumm = { ...serverPi, id: 11, name: 'sau-index', muted_until: new Date(Date.now() + 3600_000).toISOString() }
    daten([stumm], [alarmSau])
    await zeige()
    const tr = await zeileVon('sau-index')
    const zeile = screen.getAllByRole('listitem').find((x) => x.textContent?.includes('Schwelle'))
    expect(zeile).toHaveTextContent(/stummgeschaltet bis /)
    expect(tr).toHaveTextContent(/stummgeschaltet bis /)
    expect(tr).not.toHaveTextContent(/vor \d/)
  })

  test('1 fehlgeschlagener Abruf steht im Singular', async () => {
    daten([{ ...serverVps, failures: 1 }], [])
    await zeige()
    expect(await screen.findByText('ist nicht erreichbar (1 Abruf in Folge fehlgeschlagen)')).toBeInTheDocument()
  })

  test('Zeile verlinkt Name samt Art und nennt den Status', async () => {
    daten()
    await zeige()
    const link = await within(screen.getByRole('main')).findByRole('link', { name: /Manager · lokal/ })
    expect(link).toHaveAttribute('href', '/server/10')
    expect(link).toHaveTextContent('pi')
    expect(within(await zeileVon('vps-backup')).getByRole('link')).toHaveAttribute('href', '/server/13')
    expect(within(await zeileVon('vps-backup')).getByText('Nicht erreichbar')).toBeInTheDocument()
  })
})

describe('Übersicht', () => {
  test('Tabelle sortiert nach Dringlichkeit', async () => {
    daten()
    await zeige()
    await zeileVon('pi')
    const namen = within(screen.getByRole('table')).getAllByRole('link').map((l) => l.textContent)
    expect(namen).toEqual(['vps-backup Agent · Token', 'sau-index Agent · mTLS', 'pi Manager · lokal', 'nas Agent · mTLS'])
  })

  test('Zeile ohne summary zeigt "keine Daten" statt NaN', async () => {
    daten()
    await zeige()
    const tr = await zeileVon('vps-backup')
    expect(within(tr).getAllByText('keine Daten')).toHaveLength(5) // CPU, RAM, Speicher, Temperatur, Container
    expect(tr).not.toHaveTextContent('NaN')
    expect(tr).toHaveTextContent('Nicht erreichbar')
    expect(tr).toHaveTextContent('Agent · Token')
    expect(tr).toHaveTextContent('vor 12 min')
  })

  test('Speicherort ist auch für Screenreader Text, nicht nur title', async () => {
    daten()
    await zeige()
    const sau = await zeileVon('sau-index')
    expect(within(sau).getByText('auf /var')).toHaveClass('sr-only')
    expect(sau).toHaveTextContent('81 % Warnung auf /var')
  })

  test('Zeile zeigt Zahl, bei Warnung mit Wort, dazu Speicherort, Container und Stummschaltung', async () => {
    daten()
    await zeige()
    const sau = await zeileVon('sau-index')
    expect(within(sau).getByText('72 %')).toBeInTheDocument()
    expect(within(sau).getByText('81 % Warnung')).toHaveAttribute('title', '/var')
    expect(sau).toHaveTextContent('9/9')
    const nas = await zeileVon('nas')
    expect(nas).toHaveTextContent('Stummgeschaltet')
    expect(nas).toHaveTextContent('5/6')
    expect(nas).toHaveTextContent(/stummgeschaltet bis /)
  })

  test('Filter Probleme zeigt nur Server mit Aufmerksamkeitsbedarf', async () => {
    const user = userEvent.setup()
    daten()
    await zeige()
    await zeileVon('pi')
    const alle = screen.getByRole('button', { name: 'Alle 4' })
    const probleme = screen.getByRole('button', { name: 'Probleme 2' })
    expect(alle).toHaveAttribute('aria-pressed', 'true')
    await user.click(probleme)
    expect(probleme).toHaveAttribute('aria-pressed', 'true')
    expect(alle).toHaveAttribute('aria-pressed', 'false')
    expect(within(screen.getByRole('table')).getAllByRole('link').map((l) => l.textContent)).toEqual(['vps-backup Agent · Token', 'sau-index Agent · mTLS'])
  })

  test('Kennzahlen zählen Server, offene Alarme und Container', async () => {
    daten()
    await zeige()
    await zeileVon('pi')
    expect(within(karte('Server')).getByText('4')).toBeInTheDocument()
    expect(karte('Server')).toHaveTextContent('2 brauchen Aufmerksamkeit')
    expect(within(karte('Offene Alarme')).getByText('1')).toBeInTheDocument()
    expect(within(karte('Container')).getByText('28/29')).toBeInTheDocument()
    expect(karte('Zuletzt aktualisiert')).toHaveTextContent(/vor \d+ s/)
    expect(karte('Zuletzt aktualisiert')).toHaveTextContent('automatisch alle 15 Sekunden')
  })

  test('Kennzahlen: alle erreichbar, Container ohne Daten', async () => {
    daten([{ ...serverPi, summary: null }], [])
    await zeige()
    await zeileVon('pi')
    expect(karte('Server')).toHaveTextContent('alle erreichbar')
    expect(within(karte('Container')).getByText('keine Daten')).toBeInTheDocument()
    expect(karte('Container')).not.toHaveTextContent('NaN')
  })

  test('Diagramm zeigt je Server eine Linie in der Legende, Zeitraum wirkt auf die Unterzeile', async () => {
    const user = userEvent.setup()
    daten()
    await zeige()
    expect(await screen.findByRole('heading', { level: 2, name: 'CPU-Auslastung' })).toBeInTheDocument()
    expect(screen.getByText('alle Server, 24 Stunden')).toBeInTheDocument()
    const legende = await screen.findByRole('list', { name: 'Legende' })
    await waitFor(() => expect(within(legende).getAllByRole('listitem')).toHaveLength(4))
    await user.click(screen.getByRole('button', { name: '7 Tage' }))
    expect(screen.getByText('alle Server, 7 Tage')).toBeInTheDocument()
  })

  test('Lastdiagramm schaltet zwischen CPU und RAM', async () => {
    const user = userEvent.setup()
    const metriken: (string | null)[] = []
    daten()
    server.use(http.get(`${BASIS}/servers/:id/history`, ({ request }) => {
      metriken.push(new URL(request.url).searchParams.get('metric'))
      return HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: VERLAUF }] })
    }))
    await zeige()
    const gruppe = await screen.findByRole('group', { name: 'Messwert' })
    expect(within(gruppe).getByRole('button', { name: 'CPU' })).toHaveAttribute('aria-pressed', 'true')
    expect(metriken).not.toContain('moni_host_memory_usage_percent')
    await user.click(within(gruppe).getByRole('button', { name: 'RAM' }))
    expect(within(gruppe).getByRole('button', { name: 'RAM' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('heading', { level: 2, name: 'RAM-Auslastung' })).toBeInTheDocument()
    await waitFor(() => expect(metriken).toContain('moni_host_memory_usage_percent'))
  })

  test('Umschalter hat CPU, RAM, Speicher und Netzwerk', async () => {
    const user = userEvent.setup()
    const metriken = new Set<string | null>()
    daten()
    server.use(http.get(`${BASIS}/servers/:id/history`, ({ request }) => {
      metriken.add(new URL(request.url).searchParams.get('metric'))
      return HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: VERLAUF }] })
    }))
    await zeige()
    const gruppe = await screen.findByRole('group', { name: 'Messwert' })
    expect(within(gruppe).getAllByRole('button').map((b) => b.textContent)).toEqual(['CPU', 'RAM', 'Speicher', 'Netzwerk'])
    await user.click(within(gruppe).getByRole('button', { name: 'Netzwerk' }))
    expect(await screen.findByRole('heading', { level: 2, name: 'Netzwerk-Durchsatz' })).toBeInTheDocument()
    const legende = await screen.findByRole('list', { name: 'Legende' })
    await waitFor(() => expect(within(legende).getAllByRole('listitem')[0]).toHaveTextContent(/\/s$/))
    expect(metriken).toContain('moni_network_receive_bytes')
    expect(metriken).toContain('moni_network_transmit_bytes')
  })

  test('Kennzahl Netzwerk summiert alle Server, ohne Werte keine Daten', async () => {
    const mit = (n: number | undefined) => (s: Server): Server => ({ ...s, summary: { ...s.summary!, network_bytes_per_second: n } })
    daten([mit(1000)(serverEins), mit(500)(serverPi)], [])
    const { unmount } = await zeige()
    await zeileVon('pi')
    expect(within(karte('Netzwerk')).getByText(`${formatWert('moni_network_receive_bytes', 1500)}/s`)).toBeInTheDocument()
    unmount()
    daten([mit(undefined)(serverPi)], [])
    await zeige()
    await zeileVon('pi')
    expect(within(karte('Netzwerk')).getByText('keine Daten')).toBeInTheDocument()
  })

  test('Legende zeigt den aktuellen Wert je Server', async () => {
    daten()
    await zeige()
    const legende = await screen.findByRole('list', { name: 'Legende' })
    await waitFor(() => expect(within(legende).getAllByRole('listitem')).toHaveLength(4))
    for (const li of within(legende).getAllByRole('listitem')) expect(li).toHaveTextContent(/30 %$/) // letzter Punkt aus VERLAUF
  })

  test('Tabelle zeigt RAM als Balken mit Zahl', async () => {
    daten()
    await zeige()
    const fuellung = (zelle: HTMLElement) => zelle.closest('td')!.querySelector<HTMLElement>('[aria-hidden="true"] > span')!
    const pi = await zeileVon('pi')
    const ram = within(pi).getByText('61 %')
    expect(fuellung(ram)).toHaveClass('bg-ok')
    expect(fuellung(ram).style.width).toBe('61%')
    const speicher = within(await zeileVon('sau-index')).getByText('81 % Warnung')
    expect(fuellung(speicher)).toHaveClass('bg-warn')
  })

  test('Mini-Kurve in der CPU-Zelle nur mit Verlaufspunkten', async () => {
    daten()
    await zeige()
    const cpu = within(await zeileVon('pi')).getByText('23 %').closest('td')!
    await waitFor(() => expect(cpu.querySelector('svg[aria-hidden="true"] path')).not.toBeNull())
    expect(cpu.querySelector('path')!.getAttribute('d')).not.toContain('NaN')
  })

  test('Mini-Kurve setzt Punkte nach Zeit, Lücken behalten ihre Breite', async () => {
    daten()
    const t0 = Date.now() - 61 * 60_000
    const punkte = [0, 1, 61].map((min) => [new Date(t0 + min * 60_000).toISOString(), 50])
    server.use(http.get(`${BASIS}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [{ labels: {}, points: punkte }] })))
    await zeige()
    const cpu = within(await zeileVon('pi')).getByText('23 %').closest('td')!
    await waitFor(() => expect(cpu.querySelector('svg[aria-hidden="true"] path')).not.toBeNull())
    const xs = cpu.querySelector('path')!.getAttribute('d')!.match(/[ML][\d.]+/g)!.map((m) => Number(m.slice(1)))
    expect(xs).toEqual([0, 1.6, 96]) // 1 von 61 Minuten, nicht die Hälfte
  })

  test('Mini-Kurve fehlt ohne Verlaufspunkte', async () => {
    daten()
    server.use(http.get(`${BASIS}/servers/:id/history`, () => HttpResponse.json({ resolution: 'raw', series: [] })))
    await zeige()
    expect(await screen.findByText('Für diesen Zeitraum liegen keine Daten vor.')).toBeInTheDocument()
    expect(within(await zeileVon('pi')).getByText('23 %').closest('td')!.querySelector('svg')).toBeNull()
  })

  test('Diagramm zeigt höchstens 8 Server und nennt den Rest', async () => {
    const viele = Array.from({ length: 10 }, (_, i) => ({ ...serverEins, id: 100 + i, name: `s${i}` }))
    daten(viele, [])
    await zeige()
    const legende = await screen.findByRole('list', { name: 'Legende' })
    await waitFor(() => expect(within(legende).getAllByRole('listitem')).toHaveLength(8))
    expect(screen.getByText('+ 2 weitere')).toBeInTheDocument()
  })

  test('Temperatur: ab 65 Warnung, ab 75 kritisch, ohne Wert keine Daten', async () => {
    const mit = (c: number | null) => ({ ...serverPi, summary: { ...serverPi.summary!, temperature_max_c: c } })
    daten([mit(70)], [])
    const { unmount } = await zeige()
    expect(await screen.findByText('70 °C Warnung')).toBeInTheDocument()
    unmount()
    daten([mit(80)], [])
    const r2 = await zeige()
    expect(await screen.findByText('80 °C kritisch')).toBeInTheDocument()
    r2.unmount()
    daten([mit(null)], [])
    await zeige()
    expect(within(await zeileVon('pi')).getAllByText('keine Daten')).toHaveLength(1)
  })

  test('Schwellen: CPU ab 85 kritisch', async () => {
    daten([{ ...serverPi, summary: { ...serverPi.summary!, cpu_percent: 85 } }], [])
    await zeige()
    expect(await screen.findByText('85 % kritisch')).toBeInTheDocument()
  })

  test('Aufmerksamkeit nennt Regel, Wert und Schwelle; die übrigen werden gezählt', async () => {
    daten()
    await zeige()
    const abschnitt = (await screen.findByRole('heading', { level: 2, name: '2 Server brauchen Aufmerksamkeit' })).closest('section')!
    const zeilen = within(abschnitt).getAllByRole('listitem')
    expect(zeilen).toHaveLength(2)
    expect(zeilen[0]).toHaveTextContent('Kritisch')
    expect(within(zeilen[0]!).getByRole('link', { name: 'vps-backup' })).toHaveAttribute('href', '/server/13')
    expect(zeilen[0]).toHaveTextContent('ist nicht erreichbar (3 Abrufe in Folge fehlgeschlagen)')
    expect(zeilen[1]).toHaveTextContent('Warnung')
    expect(within(zeilen[1]!).getByRole('link', { name: 'sau-index' })).toBeInTheDocument()
    expect(zeilen[1]).toHaveTextContent('Dateisystem voll (Einhängepunkt /var): 81 % (Schwelle 75 %)')
    expect(zeilen[1]).toHaveTextContent('seit 2 Std.')
    expect(abschnitt).toHaveTextContent('Die übrigen 2 laufen normal, davon 1 stummgeschaltet.')
  })

  test('ohne Probleme steht "Alle Server laufen normal."', async () => {
    daten([serverPi], [])
    await zeige()
    expect(await screen.findByText('Alle Server laufen normal.')).toBeInTheDocument()
  })

  test('Kopf zeigt Anzahl und Alter; Admin sieht "Server koppeln"', async () => {
    daten()
    await zeige()
    expect(await screen.findByText(/^4 Server · aktualisiert vor \d+ s$/)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Server koppeln' })).toHaveAttribute('href', '/verwaltung/server?koppeln=1')
  })

  test('Betrachter sieht keinen Knopf "Server koppeln"', async () => {
    daten()
    await zeige(sitzungBetrachter)
    await zeileVon('pi')
    expect(screen.queryByRole('link', { name: 'Server koppeln' })).not.toBeInTheDocument()
  })

  test('leer: Admin bekommt den nächsten Schritt, Betrachter nur den Satz', async () => {
    daten([], [])
    const { unmount } = await zeige()
    expect(await screen.findByText('Noch keine Server.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'CPU-Auslastung' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: 'Server koppeln' })).toHaveLength(2) // Kopf und Leerzustand
    unmount()
    await zeige(sitzungBetrachter)
    expect(await screen.findByText('Noch keine Server.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Server koppeln' })).not.toBeInTheDocument()
  })

  test('Laden zeigt ein Skelett mit aria-busy', async () => {
    server.use(http.get(`${BASIS}/servers`, () => new Promise(() => {})))
    await zeige()
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
  })

  test('Fehler ohne alte Daten zeigt nur den Hinweis', async () => {
    server.use(http.get(`${BASIS}/servers`, () => problem(500, 'kaputt')))
    await zeige()
    expect(await screen.findByRole('alert')).toHaveTextContent('Manager nicht erreichbar, neuer Versuch in 15 s')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('Fehler des Managers zeigt Hinweis und behält letzte Daten', async () => {
    daten()
    await zeige()
    await zeileVon('pi')
    server.use(http.get(`${BASIS}/servers`, () => problem(502, 'weg')))
    act(() => { window.dispatchEvent(new Event('visibilitychange')) }) // Rückkehr zum Tab löst den Abruf aus
    expect(await screen.findByRole('alert')).toHaveTextContent('Manager nicht erreichbar, neuer Versuch in 15 s')
    expect(await zeileVon('pi')).toBeInTheDocument()
  })

  test('Alarmzähler im Rahmen zählt offene firing-Alarme', async () => {
    daten(alleServer, [alarmSau, { ...alarmSau, state: 'pending' }])
    await zeige()
    await waitFor(() => expect(screen.getByRole('link', { name: 'Alarme 1 offen' })).toBeInTheDocument())
  })

  test.each([[true, 'hell'], [false, 'dunkel']])('ohne axe-Verstöße (%s)', async (hell) => {
    mockMatchMedia({ light: hell })
    daten()
    const { container } = await zeige()
    await zeileVon('pi')
    await screen.findByRole('list', { name: 'Legende' })
    expect(await axe(container)).toHaveNoViolations()
  })

  test('Seitentitel und H1 sind fokussierbar', async () => {
    daten()
    await zeige()
    expect(document.title).toBe('Übersicht – Moni')
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
  })
})
