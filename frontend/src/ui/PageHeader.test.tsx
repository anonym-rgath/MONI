import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Page, PageActions, PageHeader } from './PageHeader'

const show = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <PageHeader
        title="Users"
        intro="Who can sign in"
        breadcrumbs={[{ text: 'Administration', to: '/admin/servers' }, { text: 'Users' }]}
        tab={[{ to: '/a', text: 'Open', end: true, addition: '3' }, { to: '/a/history', text: 'History' }]}
        tabLabel="Bereiche"
        actions={<button type="button">New</button>}
        below={<p>Meta</p>}
      />
    </MemoryRouter>,
  )

// jsdom has no layout: the bar is 100 wide, the current tab sits at 300 and is 50 wide, so centring it scrolls by 275.
const layout = () => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
  return this.hasAttribute('aria-current') ? new DOMRect(300, 0, 50, 10) : new DOMRect(0, 0, 100, 10)
})
const scrolled = () => screen.getByRole('navigation', { name: 'Bereiche' }).scrollLeft
afterEach(() => { vi.restoreAllMocks() })

describe('Page header', () => {
  test('breadcrumbs: link and current page', () => {
    show('/a')
    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' })
    expect(within(nav).getByRole('link', { name: 'Administration' })).toHaveAttribute('href', '/admin/servers')
    expect(within(nav).getByText('Users')).toHaveAttribute('aria-current', 'page')
  })

  test('only the last breadcrumb is the current page', () => {
    render(
      <MemoryRouter>
        <PageHeader title="Users" intro="Who can sign in" breadcrumbs={[{ text: 'Administration' }, { text: 'Users' }]} />
      </MemoryRouter>,
    )
    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' })
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(within(nav).getByText('Users')).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByText('Administration')).not.toHaveAttribute('aria-current')
  })

  test('exactly one H1 as focus target', () => {
    show('/a')
    const h1 = screen.getAllByRole('heading', { level: 1 })
    expect(h1).toHaveLength(1)
    expect(h1[0]).toHaveAttribute('tabindex', '-1')
  })

  test('tabs mark the active route, actions and extra are visible', () => {
    show('/a/history')
    const nav = screen.getByRole('navigation', { name: 'Bereiche' })
    expect(within(nav).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: /Open/ })).not.toHaveAttribute('aria-current')
    expect(within(nav).getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New' })).toBeInTheDocument()
    expect(screen.getByText('Meta')).toBeInTheDocument()
    expect(screen.getByText('Who can sign in')).toBeInTheDocument()
  })

  test('the active tab is scrolled into view when the page opens and after a tab change', async () => {
    layout()
    show('/a/history')
    expect(scrolled()).toBe(275)
    await userEvent.click(screen.getByRole('link', { name: /Open/ }))
    expect(scrolled()).toBe(550)
  })

  test('a tab or counter that loads later scrolls again, a new value does not', () => {
    layout()
    const header = (addition?: string, more: { to: string; text: string }[] = []) => <MemoryRouter initialEntries={['/a/history']}><PageHeader title="Users" intro="Who can sign in" tabLabel="Bereiche" tab={[{ to: '/a', text: 'Open', end: true, addition }, ...more, { to: '/a/history', text: 'History' }]} /></MemoryRouter>
    const { rerender } = render(header())
    rerender(header('3'))
    expect(scrolled()).toBe(550)
    rerender(header('4'))
    expect(scrolled()).toBe(550)
    rerender(header('4', [{ to: '/a/services', text: 'Services' }]))
    expect(scrolled()).toBe(825)
  })

  test('the content places its button in the header', () => {
    render(<MemoryRouter><Page title="Users" intro="Who can sign in"><main><PageActions><button type="button">Create</button></PageActions></main></Page></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Create' }).closest('header')).toContainElement(screen.getByRole('heading', { level: 1 }))
  })
})
