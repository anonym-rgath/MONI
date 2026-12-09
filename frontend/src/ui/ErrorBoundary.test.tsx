import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { lazy, Suspense } from 'react'
import { MemoryRouter, Link, Route, Routes } from 'react-router'
import { expect, test, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { serverSau, sessionAdmin, sessionMfa, snapshotSau } from '../test/fixtures'
import { showApp } from '../test/render'
import { BASE, server, sessionResponse } from '../test/server'
import { FocusOnNavigate } from './FocusOnNavigate'
import { ErrorBoundary } from './ErrorBoundary'

// One page in the frame and one sign-in page each throw on render.
vi.mock('../pages/account/Account', () => ({ Account: () => { throw new Error('kaputt') }, AccountDetails: () => null, AccountSecurity: () => null, AccountSettings: () => null }))
vi.mock('../pages/signin/SecondFactor', () => ({ SecondFactor: () => { throw new Error('kaputt') } }))
// One server detail tab throws, the others stay real.
vi.mock('../pages/server/Tabs', async (original) => ({ ...(await original<object>()), FileSystemsTab: () => { throw new Error('kaputt') } }))

test('a failed lazy load shows a notice with reload, the navigation stays', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}) // React reports the caught error
  const Broken = lazy(() => Promise.reject(new Error('Failed to fetch dynamically imported module')))
  const fresh = vi.fn()
  vi.stubGlobal('location', { ...location, reload: fresh })
  render(
    <>
      <nav aria-label="Haupt">Navigation</nav>
      <ErrorBoundary><Suspense fallback="loading"><Broken /></Suspense></ErrorBoundary>
    </>,
  )
  const notice = await screen.findByRole('alert')
  expect(notice).toHaveTextContent('This page could not be loaded.')
  expect(screen.getByRole('navigation', { name: 'Haupt' })).toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }))
  expect(fresh).toHaveBeenCalled()
  vi.mocked(console.error).mockRestore()
})

test('focus moves to the H1 of a lazily loaded page', async () => {
  const Late = lazy(() => new Promise<{ default: () => React.JSX.Element }>((ok) => setTimeout(() => ok({ default: () => <h1 tabIndex={-1}>Late arrival</h1> }), 20)))
  render(
    <MemoryRouter initialEntries={['/']}>
      <FocusOnNavigate />
      <Link to="/spaet">there</Link>
      <Routes>
        <Route path="/" element={<h1 tabIndex={-1}>Start</h1>} />
        <Route path="/spaet" element={<Suspense fallback={<p>loading</p>}><Late /></Suspense>} />
      </Routes>
    </MemoryRouter>,
  )
  await userEvent.setup().click(screen.getByRole('link', { name: 'there' }))
  const h1 = await screen.findByRole('heading', { name: 'Late arrival' })
  await vi.waitFor(() => expect(h1).toHaveFocus())
})

test('render error of a page: notice in the frame, navigation stays, switching pages recovers', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(sessionResponse(sessionAdmin))
  showApp('/account')
  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded.')
  expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument()
  await userEvent.setup().click(screen.getByRole('link', { name: 'Overview' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  vi.mocked(console.error).mockRestore()
})

test('render error of a sign-in page shows the notice instead of an empty app', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(sessionResponse(sessionMfa))
  showApp('/login/second-factor')
  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded.')
  vi.mocked(console.error).mockRestore()
})

test('render error of a tab: header and tabs stay, switching tabs recovers', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  server.use(
    sessionResponse(sessionAdmin),
    http.get(`${BASE}/servers/${serverSau.id}`, () => HttpResponse.json(serverSau)),
    http.get(`${BASE}/servers/${serverSau.id}/snapshot`, () => HttpResponse.json(snapshotSau)),
    http.get(`${BASE}/servers/${serverSau.id}/history`, () => HttpResponse.json({ resolution: 'raw', series: [] })),
    http.get(`${BASE}/alerts/history`, () => HttpResponse.json({ entries: [], next_before: null })),
  )
  showApp(`/server/${serverSau.id}/file-systems`)
  expect(await screen.findByRole('alert')).toHaveTextContent('This page could not be loaded.')
  expect(screen.getByRole('heading', { level: 1, name: new RegExp(`^${serverSau.name}`) })).toBeInTheDocument()
  const tab = screen.getByRole('navigation', { name: 'Server sections' })
  await userEvent.setup().click(within(tab).getByRole('link', { name: 'Network' }))
  expect(await screen.findByRole('region', { name: /Network/ })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  vi.mocked(console.error).mockRestore()
})
