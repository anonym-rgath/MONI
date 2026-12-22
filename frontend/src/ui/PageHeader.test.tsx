import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, test } from 'vitest'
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

  test('the content places its button in the header', () => {
    render(<MemoryRouter><Page title="Users" intro="Who can sign in"><main><PageActions><button type="button">Create</button></PageActions></main></Page></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Create' }).closest('header')).toContainElement(screen.getByRole('heading', { level: 1 }))
  })
})
