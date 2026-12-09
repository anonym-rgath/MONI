import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { Link } from 'react-router'
import { axe } from 'vitest-axe'
import { describe, expect, test } from 'vitest'
import { sessionAdmin, sessionViewer, sessionEnroll, sessionMfa } from '../test/fixtures'
import { showApp } from '../test/render'
import { server, sessionResponse } from '../test/server'
import { t } from '../strings/en'

const location = () => screen.getByTestId('location').textContent
const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })

describe('Route guard', () => {
  test('stage mfa goes to /login/zweiter-faktor, enroll to /einrichtung/zwei-faktor', async () => {
    server.use(sessionResponse(sessionMfa))
    const { unmount } = showApp('/konto')
    await waitFor(() => expect(location()).toBe('/login/zweiter-faktor'))
    unmount()
    server.use(sessionResponse(sessionEnroll))
    showApp('/')
    await waitFor(() => expect(location()).toBe('/einrichtung/zwei-faktor'))
  })

  test('without a session a protected page leads to /login with a return target', async () => {
    showApp('/alarme/regeln?x=1')
    await waitFor(() => expect(location()).toBe('/login?weiter=%2Falarme%2Fregeln%3Fx%3D1'))
  })

  test('deep link without a session: /server/3?x=1 becomes the return target', async () => {
    showApp('/server/3?x=1')
    await waitFor(() => expect(location()).toBe('/login?weiter=%2Fserver%2F3%3Fx%3D1'))
  })

  test('with stage full the sign-in pages lead to the overview', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/login')
    await waitFor(() => expect(location()).toBe('/'))
  })

  test('a viewer gets "Permission denied" on /verwaltung/benutzer', async () => {
    server.use(sessionResponse(sessionViewer))
    showApp('/verwaltung/benutzer')
    expect(await h1('Permission denied')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Users' })).not.toBeInTheDocument()
  })

  test('Permission denied sets document.title', async () => {
    server.use(sessionResponse(sessionViewer))
    showApp('/verwaltung/benutzer')
    await h1(t('guard.noPermission'))
    expect(document.title).toBe(`${t('guard.noPermission')} – ${t('app.title')}`)
  })

  test('an admin sees the administration', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/verwaltung/benutzer')
    expect(await h1('Users')).toBeInTheDocument()
  })

  test('every route from D9 has a page with an H1', async () => {
    server.use(sessionResponse(sessionAdmin))
    const paths = ['/', '/server/1', '/alarme', '/alarme/verlauf', '/alarme/regeln', '/alarme/kanaele', '/verwaltung/server',
      '/verwaltung/benutzer', '/verwaltung/tokens', '/verwaltung/audit', '/verwaltung/anmeldung', '/konto']
    for (const p of paths) {
      const { unmount } = showApp(p)
      expect(await screen.findByRole('heading', { level: 1 })).toHaveAttribute('tabindex', '-1')
      expect(location()).toBe(p)
      unmount()
    }
  })

  test('navigation marks the active page and moves focus to the H1 (not on the first load)', async () => {
    server.use(sessionResponse(sessionAdmin))
    const user = userEvent.setup()
    showApp('/')
    const h1Start = await h1('Overview')
    expect(h1Start).not.toHaveFocus()
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
    await user.click(screen.getByRole('link', { name: /^Alerts/ }))
    const h1Alerts = await h1('Alerts')
    await waitFor(() => expect(h1Alerts).toHaveFocus())
    expect(screen.getByRole('link', { name: /^Alerts/ })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current')
    expect(document.title).toBe('Alerts – Moni')
  })

  test('focus also moves to the H1 of a page without the app frame', async () => {
    server.use(http.get('/api/v1/setup', () => HttpResponse.json({ required: true })))
    showApp('/einrichtung', <Link to="/login">To the login</Link>)
    await h1('Setup')
    await userEvent.setup().click(screen.getByRole('link', { name: 'To the login' }))
    // /login redirects back when setup is needed; focus is then on the H1 of the target page
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Setup' })).toHaveFocus())
  })

  test('page frame with placeholder has no axe violations', async () => {
    server.use(sessionResponse(sessionAdmin))
    const { container } = showApp('/')
    await h1('Overview')
    expect(await axe(container)).toHaveNoViolations()
  })
})
