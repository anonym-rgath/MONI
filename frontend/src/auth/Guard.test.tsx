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
  test('stage mfa goes to /login/second-factor, enroll to /setup/two-factor', async () => {
    server.use(sessionResponse(sessionMfa))
    const { unmount } = showApp('/account')
    await waitFor(() => expect(location()).toBe('/login/second-factor'))
    unmount()
    server.use(sessionResponse(sessionEnroll))
    showApp('/')
    await waitFor(() => expect(location()).toBe('/setup/two-factor'))
  })

  test('without a session a protected page leads to /login with a return target', async () => {
    showApp('/alerts/rules?x=1')
    await waitFor(() => expect(location()).toBe('/login?next=%2Falerts%2Frules%3Fx%3D1'))
  })

  test('old German path from 2.x leads to the English page (bookmark)', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/verwaltung/rollen')
    await waitFor(() => expect(location()).toBe('/admin/roles'))
    expect(await h1('User roles')).toBeInTheDocument()
  })

  test('deep link without a session: /server/3?x=1 becomes the return target', async () => {
    showApp('/server/3?x=1')
    await waitFor(() => expect(location()).toBe('/login?next=%2Fserver%2F3%3Fx%3D1'))
  })

  test('with stage full the sign-in pages lead to the overview', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/login')
    await waitFor(() => expect(location()).toBe('/'))
  })

  test('a viewer gets "Permission denied" on /admin/users', async () => {
    server.use(sessionResponse(sessionViewer))
    showApp('/admin/users')
    expect(await h1('Permission denied')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: 'Users' })).not.toBeInTheDocument()
  })

  test('Permission denied sets document.title', async () => {
    server.use(sessionResponse(sessionViewer))
    showApp('/admin/users')
    await h1(t('guard.noPermission'))
    expect(document.title).toBe(`${t('guard.noPermission')} – ${t('app.title')}`)
  })

  test('an admin sees the administration', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/admin/users')
    expect(await h1('Users')).toBeInTheDocument()
  })

  test('every route from D9 has a page with an H1', async () => {
    server.use(sessionResponse(sessionAdmin))
    const paths = ['/', '/server/1', '/alerts', '/alerts/history', '/alerts/rules', '/alerts/channels', '/admin/servers',
      '/admin/users', '/admin/tokens', '/admin/audit', '/admin/sso', '/account']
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
    showApp('/setup', <Link to="/login">To the login</Link>)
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
