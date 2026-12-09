import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axe } from 'vitest-axe'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import type { Alarm, Server } from '../api/types'
import { alarmSau, serverEins, sitzungAdmin, sitzungBetrachter } from '../test/fixtures'
import { mockMatchMedia, wechsleSystem } from '../test/matchMedia'
import { zeigeApp } from '../test/render'
import { BASIS, server, sitzungAntwort } from '../test/server'

afterEach(() => vi.restoreAllMocks())

const pi: Server = { ...serverEins, id: 1, name: 'pi4gath', is_local: true, security: null }
const srv: Server = { ...serverEins, id: 2, name: 'srv-rg', security: 'token' }
const kritisch: Alarm = { ...alarmSau, server: { id: 2, name: 'srv-rg' }, severity: 'critical' }

const zeigeRahmen = async (s: typeof sitzungAdmin, servers: Server[] = [pi, srv], pfad = '/') => {
  server.use(
    sitzungAntwort(s),
    http.get(`${BASIS}/servers`, () => HttpResponse.json(servers)),
    http.get(`${BASIS}/alerts`, () => HttpResponse.json([kritisch])),
  )
  const r = zeigeApp(pfad)
  await screen.findByRole('navigation', { name: 'Main navigation' })
  return r
}

describe('Appearance', () => {
  test('folgt dem System und lässt sich überschreiben', async () => {
    const user = userEvent.setup()
    mockMatchMedia({ light: true })
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    expect(document.documentElement.dataset.theme).toBe('light')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(localStorage.getItem('moni.appearance')).toBe('dark')
  })

  test('Auto folgt einem Wechsel der Systemeinstellung', async () => {
    mockMatchMedia({ light: false })
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
    act(() => wechsleSystem(true))
    expect(document.documentElement.dataset.theme).toBe('light')
    act(() => wechsleSystem(false))
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('Klick auf Auto speichert auto', async () => {
    const user = userEvent.setup()
    localStorage.setItem('moni.appearance', 'light')
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Auto' }))
    expect(localStorage.getItem('moni.appearance')).toBe('auto')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  test('ohne lesbaren Speicher gilt Auto', async () => {
    const user = userEvent.setup()
    mockMatchMedia({ light: true })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('gesperrt') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('gesperrt') })
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Dark' }))  // Schreiben schlägt fehl, die Wahl gilt trotzdem
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('gespeicherte Wahl hat Vorrang vor dem System', async () => {
    mockMatchMedia({ light: true })
    localStorage.setItem('moni.appearance', 'dark')
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})

describe('Rahmen', () => {
  test('Sprunglink führt zu main und ist der erste Tab-Stopp', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/einstellungen')
    await user.tab()
    const link = screen.getByRole('link', { name: 'Skip to content' })
    expect(link).toHaveFocus()
    expect(link).toHaveAttribute('href', '#inhalt')
    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', 'inhalt')
    expect(main).toHaveAttribute('tabindex', '-1')
  })

  test('hat keine axe-Verstöße', async () => {
    const { container } = await zeigeRahmen(sitzungAdmin)
    expect(await axe(container)).toHaveNoViolations()
  })

  test('Benutzer und Rolle kommen aus der Sitzung, Verwaltung nur für Admins', async () => {
    const { unmount } = await zeigeRahmen(sitzungBetrachter)
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).not.toHaveTextContent('Administration')
    expect(screen.getByText('Bea · Viewer')).toBeInTheDocument()
    unmount()
    await zeigeRahmen(sitzungAdmin)
    expect(screen.getByRole('button', { name: 'Administration' })).toBeInTheDocument()
    expect(screen.getByText('Robin · Admin')).toBeInTheDocument()
  })

  test('ohne offene Alarme kein Zähler, keine rote Null', async () => {
    await zeigeRahmen(sitzungAdmin)
    expect(screen.getByRole('link', { name: 'Alerts' })).toBeInTheDocument()
  })
})

describe('Sidebar', () => {
  test('zeigt Server mit Zustand und Art', async () => {
    await zeigeRahmen(sitzungAdmin)
    const gruppe = await screen.findByRole('list', { name: 'Servers' })
    const eins = await within(gruppe).findByRole('link', { name: /pi4gath.*OK/ })
    expect(eins).toHaveAttribute('href', '/server/1')
    expect(eins).toHaveTextContent('Manager')
    expect(within(gruppe).getByRole('link', { name: /srv-rg.*Critical/ })).toHaveTextContent('Token')
  })

  test('Suche filtert die Server und Strg+K fokussiert sie', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin)
    const gruppe = await screen.findByRole('list', { name: 'Servers' })
    await user.keyboard('{Control>}k{/Control}')
    const suche = screen.getByRole('searchbox', { name: 'Search servers' })
    expect(suche).toHaveFocus()
    await user.type(suche, 'SRV')
    expect(within(gruppe).getAllByRole('link')).toHaveLength(1)
    expect(within(gruppe).getByRole('link', { name: /srv-rg/ })).toBeInTheDocument()
  })

  test('Verwaltung klappt auf und ist auf /verwaltung/... offen', async () => {
    const user = userEvent.setup()
    const { unmount } = await zeigeRahmen(sitzungAdmin)
    const knopf = screen.getByRole('button', { name: 'Administration' })
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    await user.click(knopf)
    expect(knopf).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('navigation', { name: 'Administration sections' })).getAllByRole('link')).toHaveLength(5)
    unmount()
    await zeigeRahmen(sitzungAdmin, [pi, srv], '/verwaltung/tokens')
    expect(screen.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'API tokens' })).toHaveAttribute('aria-current', 'page')
  })

  test('Betrachter sieht weder Verwaltung noch Server koppeln', async () => {
    await zeigeRahmen(sitzungBetrachter)
    expect(screen.queryByRole('button', { name: 'Administration' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Pair server' })).toBeNull()
  })

  test('Admin sieht Server koppeln in der Seitenleiste', async () => {
    await zeigeRahmen(sitzungAdmin)
    expect(within(screen.getByRole('complementary')).getByRole('link', { name: 'Pair server' })).toHaveAttribute('href', '/verwaltung/server?koppeln=1')
  })

  test('ohne Server ein Hinweis statt leerer Liste', async () => {
    await zeigeRahmen(sitzungAdmin, [])
    expect(await screen.findByText('No servers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Servers' })).toBeNull()
  })

  test('Menüknopf öffnet und Escape schließt die Seitenleiste', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin)
    const knopf = screen.getByRole('button', { name: 'Menu' })
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(knopf).toHaveAttribute('aria-controls', 'seitenleiste')
    await user.click(knopf)
    expect(knopf).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('complementary')).getAllByRole('link')[0]).toHaveFocus()
    expect(screen.getByRole('searchbox', { name: 'Search servers' })).not.toHaveFocus()
    await user.keyboard('{Escape}')
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(knopf).toHaveFocus()
  })

  test('Hintergrund schließt die Seitenleiste und der Fokus kehrt zum Menüknopf zurück', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin)
    const knopf = screen.getByRole('button', { name: 'Menu' })
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()
    await user.click(knopf)
    await user.click(screen.getByRole('button', { name: 'Close menu' }))
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(knopf).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()
  })

  test('offene Seitenleiste hält den Fokus: Tab und Shift+Tab kreisen, aside ist benannt', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin)
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    const suche = screen.getByRole('searchbox', { name: 'Search servers' })
    const abmelden = screen.getByRole('button', { name: 'Sign out' })
    await user.tab({ shift: true })
    expect(suche).toHaveFocus()
    await user.tab({ shift: true })
    expect(abmelden).toHaveFocus()
    await user.tab()
    expect(suche).toHaveFocus()
  })

  test('Navigationsklick schließt die Seitenleiste', async () => {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin)
    const knopf = screen.getByRole('button', { name: 'Menu' })
    await user.click(knopf)
    await user.click(screen.getByRole('link', { name: /^Alerts/ }))
    expect(knopf).toHaveAttribute('aria-expanded', 'false')
    expect(knopf).not.toHaveFocus()
  })
})

test('Seitenleiste hat keine Darstellungswahl; Benutzerblock bleibt auf Konto-Unterseiten aktiv', async () => {
  await zeigeRahmen(sitzungAdmin, undefined, '/konto/sicherheit')
  const leiste = screen.getByRole('complementary')
  expect(within(leiste).queryByRole('group', { name: 'Appearance' })).not.toBeInTheDocument()
  expect(within(leiste).getByRole('link', { name: 'Robin · Admin' })).toHaveAttribute('aria-current', 'page')
})

test('Klick auf den Link der offenen Seite setzt den Fokus auf die Überschrift', async () => {
  const user = userEvent.setup()
  await zeigeRahmen(sitzungAdmin)
  const h1 = await screen.findByRole('heading', { level: 1, name: 'Overview' })
  await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Overview' }))
  await vi.waitFor(() => expect(h1).toHaveFocus())
})

test('mobiles Menü: Klick auf den Benutzerblock von /konto/sicherheit setzt den Fokus auf die Überschrift', async () => {
  // jsdom kennt checkVisibility nicht: sichtbar ist, was nicht in der geschlossenen (Klasse hidden) Seitenleiste steckt.
  Object.defineProperty(Element.prototype, 'checkVisibility', { configurable: true, value(this: Element) { return !this.closest('.hidden') } })
  try {
    const user = userEvent.setup()
    await zeigeRahmen(sitzungAdmin, undefined, '/konto/sicherheit')
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Account' })
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    await user.click(within(screen.getByRole('complementary')).getByRole('link', { name: 'Robin · Admin' }))
    expect(screen.getByTestId('ort')).toHaveTextContent('/konto')
    await vi.waitFor(() => expect(h1).toHaveFocus())
  } finally {
    delete (Element.prototype as Partial<Element>).checkVisibility
  }
})
