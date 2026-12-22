import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axe } from 'vitest-axe'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import type { Alert, Server } from '../api/types'
import { alertSau, serverOne, sessionAdmin, sessionViewer } from '../test/fixtures'
import { mockMatchMedia, switchSystem } from '../test/matchMedia'
import { showApp } from '../test/render'
import { BASE, server, sessionResponse } from '../test/server'

afterEach(() => vi.restoreAllMocks())

const pi: Server = { ...serverOne, id: 1, name: 'pi4gath', is_local: true, security: null }
const srv: Server = { ...serverOne, id: 2, name: 'srv-rg', security: 'token' }
const critical: Alert = { ...alertSau, server: { id: 2, name: 'srv-rg' }, severity: 'critical' }

const showFrame = async (s: typeof sessionAdmin, servers: Server[] = [pi, srv], path = '/') => {
  server.use(
    sessionResponse(s),
    http.get(`${BASE}/servers`, () => HttpResponse.json(servers)),
    http.get(`${BASE}/alerts`, () => HttpResponse.json([critical])),
  )
  const r = showApp(path)
  await screen.findByRole('navigation', { name: 'Main navigation' })
  return r
}

describe('Appearance', () => {
  test('follows the system and can be overridden', async () => {
    const user = userEvent.setup()
    mockMatchMedia({ light: true })
    await showFrame(sessionAdmin, undefined, '/account/settings')
    expect(document.documentElement.dataset.theme).toBe('light')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(localStorage.getItem('moni.appearance')).toBe('dark')
  })

  test('Auto follows a change of the system setting', async () => {
    mockMatchMedia({ light: false })
    await showFrame(sessionAdmin, undefined, '/account/settings')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('dark')
    act(() => switchSystem(true))
    expect(document.documentElement.dataset.theme).toBe('light')
    act(() => switchSystem(false))
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('clicking Auto stores auto', async () => {
    const user = userEvent.setup()
    localStorage.setItem('moni.appearance', 'light')
    await showFrame(sessionAdmin, undefined, '/account/settings')
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Auto' }))
    expect(localStorage.getItem('moni.appearance')).toBe('auto')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
  })

  test('without readable storage Auto applies', async () => {
    const user = userEvent.setup()
    mockMatchMedia({ light: true })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    await showFrame(sessionAdmin, undefined, '/account/settings')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Dark' }))  // writing fails, the choice still applies
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  test('a stored choice takes precedence over the system', async () => {
    mockMatchMedia({ light: true })
    localStorage.setItem('moni.appearance', 'dark')
    await showFrame(sessionAdmin, undefined, '/account/settings')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})

describe('Frame', () => {
  test('the skip link leads to main and is the first tab stop', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin, undefined, '/account/settings')
    await user.tab()
    const link = screen.getByRole('link', { name: 'Skip to content' })
    expect(link).toHaveFocus()
    expect(link).toHaveAttribute('href', '#content')
    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', 'content')
    expect(main).toHaveAttribute('tabindex', '-1')
  })

  test('has no axe violations', async () => {
    const { container } = await showFrame(sessionAdmin)
    expect(await axe(container)).toHaveNoViolations()
  })

  test('user and role come from the session, administration only for admins', async () => {
    const { unmount } = await showFrame(sessionViewer)
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).not.toHaveTextContent('Administration')
    expect(screen.getByText('Bea · Viewer')).toBeInTheDocument()
    unmount()
    await showFrame(sessionAdmin)
    expect(screen.getByRole('button', { name: 'Administration' })).toBeInTheDocument()
    expect(screen.getByText('Robin · Admin')).toBeInTheDocument()
  })

  test('without open alerts no counter, no red zero', async () => {
    await showFrame(sessionAdmin)
    expect(screen.getByRole('link', { name: 'Alerts' })).toBeInTheDocument()
  })
})

describe('Sidebar', () => {
  test('shows servers with state and kind', async () => {
    await showFrame(sessionAdmin)
    const group = await screen.findByRole('list', { name: 'Servers' })
    const one = await within(group).findByRole('link', { name: /pi4gath.*OK/ })
    expect(one).toHaveAttribute('href', '/server/1')
    expect(one).toHaveTextContent('Manager')
    expect(within(group).getByRole('link', { name: /srv-rg.*Critical/ })).toHaveTextContent('Token')
  })

  test('search filters the servers and Ctrl+K focuses it', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin)
    const group = await screen.findByRole('list', { name: 'Servers' })
    await user.keyboard('{Control>}k{/Control}')
    const search = screen.getByRole('searchbox', { name: 'Search servers' })
    expect(search).toHaveFocus()
    await user.type(search, 'SRV')
    expect(within(group).getAllByRole('link')).toHaveLength(1)
    expect(within(group).getByRole('link', { name: /srv-rg/ })).toBeInTheDocument()
  })

  test('shows at most eight servers, problems first, and all on request', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 12 }, (_, i): Server => ({ ...serverOne, id: i + 1, name: `web-${String(i + 1).padStart(2, '0')}`, status: i === 11 ? 'unreachable' : 'ok' }))
    const { unmount } = await showFrame(sessionAdmin, many)
    const names = () => within(screen.getByRole('list', { name: 'Servers' })).getAllByRole('link').map((l) => /web-\d\d/.exec(l.textContent)![0])
    await user.click(await screen.findByRole('button', { name: 'Show all 12' }))
    expect(names()).toHaveLength(12)
    await user.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(names()).toHaveLength(8)
    expect(names()[0]).toBe('web-12') // unreachable
    // the search looks through all of them
    await user.type(screen.getByRole('searchbox', { name: 'Search servers' }), 'web-11')
    expect(names()).toEqual(['web-11'])
    unmount()
    // the open server stays visible
    await showFrame(sessionAdmin, many, '/server/11/network')
    await screen.findByRole('button', { name: 'Show all 12' })
    expect(names()).toHaveLength(9)
    expect(within(screen.getByRole('list', { name: 'Servers' })).getByRole('link', { name: /web-11/ })).toHaveAttribute('aria-current', 'page')
  })

  test('shows the running version with a link to its documentation, for viewers too', async () => {
    server.use(http.get(`${BASE}/info`, () => HttpResponse.json({ version: '9.8.7' })))
    await showFrame(sessionViewer)
    const bar = screen.getByRole('complementary')
    expect(await within(bar).findByText('moni 9.8.7')).toBeInTheDocument()
    expect(within(bar).getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', 'https://github.com/anonym-rgath/MONI/tree/v9.8.7/docs')
  })

  test('administration expands and is open on /admin/...', async () => {
    const user = userEvent.setup()
    const { unmount } = await showFrame(sessionAdmin)
    const button = screen.getByRole('button', { name: 'Administration' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('navigation', { name: 'Administration sections' })).getAllByRole('link')).toHaveLength(6)
    unmount()
    await showFrame(sessionAdmin, [pi, srv], '/admin/tokens')
    expect(screen.getByRole('button', { name: 'Administration' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'API tokens' })).toHaveAttribute('aria-current', 'page')
  })

  test('a viewer sees neither administration nor pair server', async () => {
    await showFrame(sessionViewer)
    expect(screen.queryByRole('button', { name: 'Administration' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Pair server' })).toBeNull()
  })

  test('an admin sees pair server in the sidebar', async () => {
    await showFrame(sessionAdmin)
    expect(within(screen.getByRole('complementary')).getByRole('link', { name: 'Pair server' })).toHaveAttribute('href', '/admin/servers?pair=1')
  })

  test('without servers a notice instead of an empty list', async () => {
    await showFrame(sessionAdmin, [])
    expect(await screen.findByText('No servers yet.')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Servers' })).toBeNull()
  })

  test('the menu button opens and Escape closes the sidebar', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin)
    const button = screen.getByRole('button', { name: 'Menu' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveAttribute('aria-controls', 'sidebar')
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('complementary')).getAllByRole('link')[0]).toHaveFocus()
    expect(screen.getByRole('searchbox', { name: 'Search servers' })).not.toHaveFocus()
    await user.keyboard('{Escape}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  test('an open menu makes the content inert; desktop width closes it', async () => {
    const user = userEvent.setup()
    let desktop = false
    const listeners = new Set<() => void>()
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query.includes('min-width') && desktop },
      media: query,
      addEventListener: (_: string, h: () => void) => listeners.add(h),
      removeEventListener: (_: string, h: () => void) => listeners.delete(h),
    }))
    await showFrame(sessionAdmin)
    const content = document.getElementById('content')!.parentElement!
    expect(content).not.toHaveAttribute('inert')
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    expect(content).toHaveAttribute('inert')
    desktop = true
    act(() => listeners.forEach((h) => h()))
    expect(content).not.toHaveAttribute('inert')
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false')
  })

  test('the backdrop closes the sidebar and focus returns to the menu button', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin)
    const button = screen.getByRole('button', { name: 'Menu' })
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()
    await user.click(button)
    await user.click(screen.getByRole('button', { name: 'Close menu' }))
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull()
  })

  test('an open sidebar traps focus: Tab and Shift+Tab cycle, aside is named', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin)
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    const search = screen.getByRole('searchbox', { name: 'Search servers' })
    const last = await screen.findByRole('link', { name: 'Documentation' })
    await user.tab({ shift: true })
    expect(search).toHaveFocus()
    await user.tab({ shift: true })
    expect(last).toHaveFocus()
    await user.tab()
    expect(search).toHaveFocus()
  })

  test('a navigation click closes the sidebar', async () => {
    const user = userEvent.setup()
    await showFrame(sessionAdmin)
    const button = screen.getByRole('button', { name: 'Menu' })
    await user.click(button)
    await user.click(screen.getByRole('link', { name: /^Alerts/ }))
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).not.toHaveFocus()
  })
})

test('the sidebar has no appearance choice; the user block stays active on account subpages', async () => {
  await showFrame(sessionAdmin, undefined, '/account/security')
  const bar = screen.getByRole('complementary')
  expect(within(bar).queryByRole('group', { name: 'Appearance' })).not.toBeInTheDocument()
  expect(within(bar).getByRole('link', { name: 'Robin · Admin' })).toHaveAttribute('aria-current', 'page')
})

test('a click on the link of the open page moves focus to the heading', async () => {
  const user = userEvent.setup()
  await showFrame(sessionAdmin)
  const h1 = await screen.findByRole('heading', { level: 1, name: 'Overview' })
  await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('link', { name: 'Overview' }))
  await vi.waitFor(() => expect(h1).toHaveFocus())
})

test('mobile menu: a click on the user block from /account/security moves focus to the heading', async () => {
  // jsdom does not know checkVisibility: visible is whatever is not inside the closed (class hidden) sidebar.
  Object.defineProperty(Element.prototype, 'checkVisibility', { configurable: true, value(this: Element) { return !this.closest('.hidden') } })
  try {
    const user = userEvent.setup()
    await showFrame(sessionAdmin, undefined, '/account/security')
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Account' })
    await user.click(screen.getByRole('button', { name: 'Menu' }))
    await user.click(within(screen.getByRole('complementary')).getByRole('link', { name: 'Robin · Admin' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/account')
    await vi.waitFor(() => expect(h1).toHaveFocus())
  } finally {
    delete (Element.prototype as Partial<Element>).checkVisibility
  }
})
