import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, test } from 'vitest'
import { Seitenkopf } from './PageHeader'

const zeige = (pfad: string) =>
  render(
    <MemoryRouter initialEntries={[pfad]}>
      <Seitenkopf
        titel="Benutzer"
        brotkrumen={[{ text: 'Administration', to: '/verwaltung/server' }, { text: 'Benutzer' }]}
        reiter={[{ to: '/a', text: 'Open', end: true, zusatz: '3' }, { to: '/a/verlauf', text: 'History' }]}
        reiterLabel="Bereiche"
        aktionen={<button type="button">Neu</button>}
        unter={<p>Meta</p>}
      />
    </MemoryRouter>,
  )

describe('Seitenkopf', () => {
  test('Brotkrumen: Link und aktuelle Seite', () => {
    zeige('/a')
    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' })
    expect(within(nav).getByRole('link', { name: 'Administration' })).toHaveAttribute('href', '/verwaltung/server')
    expect(within(nav).getByText('Benutzer')).toHaveAttribute('aria-current', 'page')
  })

  test('nur die letzte Brotkrume ist die aktuelle Seite', () => {
    render(
      <MemoryRouter>
        <Seitenkopf titel="Benutzer" brotkrumen={[{ text: 'Administration' }, { text: 'Benutzer' }]} />
      </MemoryRouter>,
    )
    const nav = screen.getByRole('navigation', { name: 'Breadcrumbs' })
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
    expect(within(nav).getByText('Benutzer')).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByText('Administration')).not.toHaveAttribute('aria-current')
  })

  test('genau eine H1 als Fokusziel', () => {
    zeige('/a')
    const h1 = screen.getAllByRole('heading', { level: 1 })
    expect(h1).toHaveLength(1)
    expect(h1[0]).toHaveAttribute('tabindex', '-1')
  })

  test('Reiter markieren die aktive Route, Aktionen und Zusatz sind sichtbar', () => {
    zeige('/a/verlauf')
    const nav = screen.getByRole('navigation', { name: 'Bereiche' })
    expect(within(nav).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: /Open/ })).not.toHaveAttribute('aria-current')
    expect(within(nav).getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Neu' })).toBeInTheDocument()
    expect(screen.getByText('Meta')).toBeInTheDocument()
  })
})
