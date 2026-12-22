import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaultScheduler, notifyManager } from '@tanstack/react-query'
import { delay, http, HttpResponse } from 'msw'
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { sessionAdmin, sessionEnroll, sessionMfa } from '../test/fixtures'
import { Probe, showApp } from '../test/render'
import { problem, server, sessionResponse } from '../test/server'
import { safeTarget } from './Session'

const location = () => screen.getByTestId('location').textContent
const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })

// Records every location the router accepts (including short intermediate stops).
const locations: string[] = []
function Tracker() {
  const { pathname, search } = useLocation()
  useEffect(() => { locations.push(pathname + search) }, [pathname, search])
  return null
}

describe('Session', () => {
  test('without a session (401) stage none and /login apply', async () => {
    showApp('/')
    await waitFor(() => expect(location()).toBe('/login?next=%2F'))
    expect(await h1('Sign in')).toBeInTheDocument()
  })

  test('a write request sends the CSRF header from the session', async () => {
    let csrf: string | null = null
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/probe', ({ request }) => {
      csrf = request.headers.get('X-CSRF-Token')
      return new HttpResponse(null, { status: 204 })
    }))
    showApp('/', <Probe />)
    await h1('Overview')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Writing' }))
    await waitFor(() => expect(csrf).toBe('csrf-admin'))
  })

  test('401 with a session leads to /login with expired and a return target', async () => {
    server.use(sessionResponse(sessionAdmin), http.get('/api/v1/alerts', () => problem(401, 'Session expired')))
    showApp('/alerts?x=1', <Probe />)
    await h1('Alerts')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(location()).toBe('/login?expired=1&next=%2Falerts%3Fx%3D1'))
    expect(await h1('Sign in')).toBeInTheDocument()
  })

  // Previously: two navigations (handler and guard); depending on the order, /login?next=… without expired won.
  // A synchronous query scheduler forces the former losing order; both orders must end the same.
  test('expiry navigates exactly once: straight to /login with expired, without an intermediate stop', async () => {
    for (const interval of [(cb: () => void) => cb(), defaultScheduler]) {
      notifyManager.setScheduler(interval)
      try {
        server.use(sessionResponse(sessionAdmin), http.get('/api/v1/alerts', () => problem(401, 'Not signed in')))
        locations.length = 0
        const { unmount } = showApp('/alerts?x=1', <><Probe /><Tracker /></>)
        await h1('Alerts')
        await userEvent.setup().click(screen.getByRole('button', { name: 'Send request' }))
        await h1('Sign in')
        await new Promise((r) => setTimeout(r, 50)) // late redirects would have happened by now
        expect(locations).toEqual(['/alerts?x=1', '/login?expired=1&next=%2Falerts%3Fx%3D1'])
        unmount()
      } finally {
        notifyManager.setScheduler(defaultScheduler)
      }
    }
  })

  test('a direct api.post with 401 "Not signed in" signs out (expired)', async () => {
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/probe', () => problem(401, 'Not signed in')))
    showApp('/alerts', <Probe />)
    await h1('Alerts')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Writing' }))
    await waitFor(() => expect(location()).toBe('/login?expired=1&next=%2Falerts'))
  })

  test('a direct api.post with 401 code sign_in_failed does not sign out', async () => {
    let sent = false
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/probe', () => { sent = true; return problem(401, 'Sign-in failed', 'sign_in_failed') }))
    showApp('/alerts', <Probe />)
    await h1('Alerts')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Writing' }))
    await waitFor(() => expect(sent).toBe(true))
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe('/alerts')
    expect(screen.getByRole('heading', { level: 1, name: 'Alerts' })).toBeInTheDocument()
  })

  test('expiry in stage mfa signs out (expired)', async () => {
    server.use(sessionResponse(sessionMfa), http.post('/api/v1/auth/login/mfa', () => problem(401, 'Not signed in')))
    const user = userEvent.setup()
    showApp('/login/second-factor')
    await h1('Second factor')
    await user.type(screen.getByLabelText('Code from the authenticator app'), '123456')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(location()).toBe('/login?expired=1'))
    expect(await h1('Sign in')).toBeInTheDocument()
  })

  test('a wrong code in stage mfa (401 code sign_in_failed) stays on the form', async () => {
    server.use(sessionResponse(sessionMfa), http.post('/api/v1/auth/login/mfa', () => problem(401, 'Sign-in failed', 'sign_in_failed')))
    const user = userEvent.setup()
    showApp('/login/second-factor')
    await h1('Second factor')
    await user.type(screen.getByLabelText('Code from the authenticator app'), '123456')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Sign-in failed')).toBeInTheDocument()
    expect(location()).toBe('/login/second-factor')
  })

  test('expiry in stage enroll signs out (expired)', async () => {
    server.use(sessionResponse({ ...sessionEnroll, two_factor_required: true }), http.post('/api/v1/auth/totp/setup', () => problem(401, 'Not signed in')))
    showApp('/setup/two-factor')
    await waitFor(() => expect(location()).toBe('/login?expired=1'))
    expect(await h1('Sign in')).toBeInTheDocument()
  })

  test('401 with code pairing_token_invalid does not sign out', async () => {
    server.use(sessionResponse(sessionAdmin), http.get('/api/v1/alerts', () => problem(401, 'Invalid pairing token', 'pairing_token_invalid')))
    showApp('/alerts', <Probe />)
    await h1('Alerts')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Invalid pairing token'))
    expect(location()).toBe('/alerts')
  })

  test('if the session expires on refetch, it goes to /login with expired', async () => {
    server.use(sessionResponse(sessionAdmin))
    showApp('/account')
    await h1('Account')
    server.use(sessionResponse(null))
    window.dispatchEvent(new Event('visibilitychange')) // returning to the tab triggers the refetch
    await waitFor(() => expect(location()).toBe('/login?expired=1&next=%2Faccount'))
  })

  test('sign-out sends CSRF, clears the query cache and jumps to /login', async () => {
    let csrf: string | null = null
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/auth/logout', ({ request }) => {
      csrf = request.headers.get('X-CSRF-Token')
      return new HttpResponse(null, { status: 204 })
    }))
    const user = userEvent.setup()
    showApp('/', <Probe />)
    await h1('Overview')
    await user.click(screen.getByRole('button', { name: 'Set value' }))
    await user.click(screen.getByRole('button', { name: 'Read value' }))
    expect(screen.getByTestId('value')).toHaveTextContent('set')
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(location()).toBe('/login'))
    expect(csrf).toBe('csrf-admin')
    await user.click(screen.getByRole('button', { name: 'Read value' }))
    expect(screen.getByTestId('value')).toHaveTextContent('undefined')
  })

  test('sign-out signs out even if the manager does not answer', async () => {
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/auth/logout', () => HttpResponse.error()))
    showApp('/')
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(location()).toBe('/login?signout=pending'))
    expect(await h1('Sign in')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('The manager did not confirm the sign-out')
  })

  test('sign-out during a running query shows no "session expired" message', async () => {
    let expired = false // the overview itself queries /alerts; the 401 should only arrive during the logout
    server.use(sessionResponse(sessionAdmin),
      http.get('/api/v1/alerts', () => (expired ? problem(401, 'Not signed in') : HttpResponse.json([]))),
      http.post('/api/v1/auth/logout', async () => { await delay(150); return new HttpResponse(null, { status: 204 }) }))
    const user = userEvent.setup()
    showApp('/', <Probe />)
    await h1('Overview')
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expired = true
    await user.click(screen.getByRole('button', { name: 'Send request' })) // 401 arrives while the logout is still running
    await h1('Sign in')
    await new Promise((r) => setTimeout(r, 300))
    expect(location()).toBe('/login')
    expect(screen.queryByText(/session has expired/)).not.toBeInTheDocument()
  })

  test('401 on the logout call itself ends signed out without an error page', async () => {
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/auth/logout', () => problem(401, 'Not signed in')))
    showApp('/')
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await h1('Sign in')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe('/login')
    expect(screen.queryByText(/session has expired/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('sign-out hangs → signed out locally after 10 s', async () => {
    server.use(sessionResponse(sessionAdmin), http.post('/api/v1/auth/logout', async () => { await delay('infinite') }))
    showApp('/')
    const button = await screen.findByRole('button', { name: 'Sign out' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // AbortSignal.timeout runs on the engine's own clock, which fake timers do not reach: rebuild it on setTimeout
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController()
      setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms)
      return c.signal
    })
    try {
      fireEvent.click(button)
      expect(timeout).toHaveBeenCalledWith(10_000)
      await vi.advanceTimersByTimeAsync(9_000)
      expect(location()).toBe('/')
      await vi.advanceTimersByTimeAsync(1_500)
    } finally {
      timeout.mockRestore()
      vi.useRealTimers()
    }
    await waitFor(() => expect(location()).toBe('/login?signout=pending'))
    expect(await h1('Sign in')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('The manager did not confirm the sign-out')
  })

  test('safeTarget rejects open-redirect targets', () => {
    for (const evil of ['//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil', '/.//evil', '/a/..//evil', '/%2e//evil', 'https://evil.example', 'javascript:alert(1)', 'alerts', '', null]) {
      expect(safeTarget(evil), String(evil)).toBeNull()
    }
    expect(safeTarget('/alerts?x=1')).toBe('/alerts?x=1')
    expect(safeTarget('/server/3?x=1#a')).toBe('/server/3?x=1#a')
    expect(safeTarget('/%2F%2Fevil')).toBe('/%2F%2Fevil')
  })

  test('error on the first session load: notice instead of redirect, retry works', async () => {
    const user = userEvent.setup()
    for (const response of [() => HttpResponse.error(), () => problem(500, 'Internal error')]) {
      server.use(http.get('/api/v1/auth/session', response))
      const { unmount } = showApp('/account')
      const notice = await screen.findByRole('alert')
      expect(notice).toHaveTextContent(/Manager unreachable\.|Internal error/)
      expect(location()).toBe('/account')
      server.use(sessionResponse(sessionAdmin))
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      await h1('Account')
      expect(location()).toBe('/account')
      unmount()
    }
  })
})
