import { focusManager, useQueryClient } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { axe } from 'vitest-axe'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Session } from '../../api/types'
import { sessionAdmin, sessionEnroll, sessionMfa } from '../../test/fixtures'
import { showApp } from '../../test/render'
import { problem, server } from '../../test/server'

const B = '/api/v1'
const location = () => screen.getByTestId('location').textContent
const h1 = (name: string) => screen.findByRole('heading', { level: 1, name })

// The "server session": POST handlers set it, GET /auth/session returns it.
let latest: Session | null = null
beforeEach(() => {
  latest = null
  server.use(http.get(`${B}/auth/session`, () => (latest ? HttpResponse.json(latest) : problem(401, 'Not signed in'))))
})

const signIn = async (user: ReturnType<typeof userEvent.setup>, mail = 'robin@example.test', pw = 'secret-1234') => {
  await user.type(await screen.findByLabelText('Email address'), mail)
  await user.type(screen.getByLabelText('Password'), pw)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
}

describe('Login', () => {
  test('fields are empty and carry the right autocomplete values', async () => {
    showApp('/login')
    const mail = await screen.findByLabelText('Email address')
    expect(mail).toHaveValue('')
    expect(mail).toHaveAttribute('autocomplete', 'username')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password')
    expect(screen.getByRole('main')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Appearance' })).not.toBeInTheDocument()
  })

  test('stage mfa leads to the code input, enroll to the setup', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/login`, async ({ request }) => {
      expect(await request.json()).toEqual({ email: 'robin@example.test', password: 'secret-1234' })
      latest = sessionMfa
      return HttpResponse.json({ stage: 'mfa' })
    }))
    const { unmount } = showApp('/login')
    await signIn(user)
    await waitFor(() => expect(location()).toBe('/login/second-factor'))
    expect(await h1('Second factor')).toBeInTheDocument()
    unmount()

    latest = null
    server.use(http.post(`${B}/auth/login`, () => {
      latest = sessionEnroll
      return HttpResponse.json({ stage: 'enroll' })
    }))
    showApp('/login')
    await signIn(user)
    await waitFor(() => expect(location()).toBe('/setup/two-factor'))
  })

  test('the return target is kept across the second factor', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/login`, () => {
      latest = sessionMfa
      return HttpResponse.json({ stage: 'mfa' })
    }))
    showApp('/login?next=%2Faccount')
    await signIn(user)
    await waitFor(() => expect(location()).toBe('/login/second-factor?next=%2Faccount'))
  })

  test.each([['/login?next=%2Faccount', '/account', 'Account'], ['/login', '/', 'Overview']])('password login with stage full from %s lands on %s, not back in the login', async (start, target, title) => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/login`, () => {
      latest = sessionAdmin
      return HttpResponse.json({ stage: 'full' })
    }))
    showApp(start)
    await signIn(user)
    expect(await h1(title)).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(location()).toBe(target)
  })

  test('a wrong password shows the API detail and keeps the email', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/login`, () => problem(401, 'Sign-in failed')))
    showApp('/login')
    await signIn(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed')
    expect(screen.getByLabelText('Email address')).toHaveValue('robin@example.test')
    expect(location()).toBe('/login')
  })

  test('OIDC providers appear as links with the right start URL; without providers no divider', async () => {
    server.use(http.get(`${B}/auth/oidc`, () => HttpResponse.json({ providers: [{ id: 'google', label: 'Google' }, { id: 'ms/\u00fc', label: 'Microsoft' }] })))
    const { unmount } = showApp('/login')
    expect(await screen.findByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', '/api/v1/auth/oidc/start?provider=google')
    expect(screen.getByRole('link', { name: 'Sign in with Microsoft' })).toHaveAttribute('href', '/api/v1/auth/oidc/start?provider=ms%2F%C3%BC')
    expect(screen.getByText('or')).toBeInTheDocument()
    unmount()

    server.use(http.get(`${B}/auth/oidc`, () => HttpResponse.json({ providers: [] })))
    showApp('/login')
    await screen.findByLabelText('Email address')
    expect(screen.queryByText('or')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /anmelden/ })).not.toBeInTheDocument()
  })

  test('error=oidc and expired=1 show their notices', async () => {
    const { unmount } = showApp('/login?error=oidc')
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in through the provider failed. Try again or sign in with your password.')
    unmount()
    showApp('/login?expired=1')
    expect(await screen.findByText('Your session has expired. Please sign in again.')).toBeInTheDocument()
  })

  test('when setup is needed, it goes to the setup', async () => {
    server.use(http.get(`${B}/setup`, () => HttpResponse.json({ required: true })))
    showApp('/login')
    await waitFor(() => expect(location()).toBe('/setup'))
    expect(await h1('Setup')).toBeInTheDocument()
  })

  test('submit is locked during the request', async () => {
    const user = userEvent.setup()
    let free = () => {}
    const lock = new Promise<void>((r) => { free = r })
    let count = 0
    server.use(http.post(`${B}/auth/login`, async () => {
      count++
      await lock
      return problem(401, 'Sign-in failed')
    }))
    showApp('/login')
    await signIn(user)
    const button = screen.getByRole('button', { name: /Continue|Sending/ })
    await waitFor(() => expect(button).toBeDisabled())
    await user.click(button)
    free()
    await screen.findByRole('alert')
    expect(count).toBe(1)
  })

  test('the sign-in page has no axe violations', async () => {
    server.use(http.get(`${B}/auth/oidc`, () => HttpResponse.json({ providers: [{ id: 'google', label: 'Google' }] })))
    const { container } = showApp('/login?error=oidc')
    await screen.findByRole('link', { name: 'Sign in with Google' })
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('Second factor', () => {
  beforeEach(() => { latest = sessionMfa })

  test('TOTP field: numeric, one-time-code; success leads to next or /', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/login/mfa`, async ({ request }) => {
      expect(await request.json()).toEqual({ code: '123456' })
      latest = sessionAdmin
      return HttpResponse.json({ stage: 'full' })
    }))
    const { unmount } = showApp('/login/second-factor?next=%2Faccount')
    const field = await screen.findByLabelText('Code from the authenticator app')
    expect(field).toHaveAttribute('inputmode', 'numeric')
    expect(field).toHaveAttribute('autocomplete', 'one-time-code')
    await user.type(field, '123456')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(location()).toBe('/account'))
    unmount()

    latest = sessionMfa
    showApp('/login/second-factor?next=%2F%2Fevil.test')
    await user.type(await screen.findByLabelText('Code from the authenticator app'), '123456')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(location()).toBe('/'))
  })

  test('a pasted code with spaces is cleaned up', async () => {
    const user = userEvent.setup()
    showApp('/login/second-factor')
    const field = await screen.findByLabelText('Code from the authenticator app')
    await user.click(field)
    await user.paste('123 456')
    expect(field).toHaveValue('123456')
  })

  test('the switch changes to the recovery code and back', async () => {
    const user = userEvent.setup()
    let sent: unknown
    server.use(http.post(`${B}/auth/login/mfa`, async ({ request }) => {
      sent = await request.json()
      return problem(401, 'Sign-in failed', 'sign_in_failed') // fixed backend text for wrong factors; does not sign out (P6-R13)
    }))
    showApp('/login/second-factor')
    await user.click(await screen.findByRole('button', { name: 'Use a recovery code instead' }))
    expect(screen.queryByLabelText('Code from the authenticator app')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Recovery code'), 'abcd-1234')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed')
    expect(sent).toEqual({ code: 'abcd-1234' })
    expect(screen.getByLabelText('Recovery code')).toHaveValue('abcd-1234')
    await user.click(screen.getByRole('button', { name: 'Use a code from the app instead' }))
    expect(screen.getByLabelText('Code from the authenticator app')).toHaveValue('')
  })

  test('the page has no axe violations', async () => {
    const { container } = showApp('/login/second-factor')
    await h1('Second factor')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('Initial setup', () => {
  beforeEach(() => { server.use(http.get(`${B}/setup`, () => HttpResponse.json({ required: true }))) })

  test('creates the account and leads to the two-factor setup; hint about the setup token', async () => {
    const user = userEvent.setup()
    let sent: unknown
    server.use(http.post(`${B}/setup`, async ({ request }) => {
      sent = await request.json()
      latest = sessionEnroll
      return HttpResponse.json({ stage: 'enroll' })
    }))
    showApp('/setup')
    await user.type(await screen.findByLabelText('Setup token'), 'tok-123')
    expect(screen.getByLabelText('Setup token')).toHaveAccessibleDescription('The setup token is in the manager log.')
    await user.type(screen.getByLabelText('Name'), 'Robin')
    await user.type(screen.getByLabelText('Email address'), 'robin@example.test')
    await user.type(screen.getByLabelText('Password'), 'secret-1234-xyz')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await waitFor(() => expect(location()).toBe('/setup/two-factor'))
    expect(sent).toEqual({ setup_token: 'tok-123', email: 'robin@example.test', name: 'Robin', password: 'secret-1234-xyz' })
  })

  test('an API error appears at the top, inputs stay', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/setup`, () => problem(403, 'Setup token is invalid')))
    showApp('/setup')
    await user.type(await screen.findByLabelText('Setup token'), 'wrong')
    await user.type(screen.getByLabelText('Name'), 'Robin')
    await user.type(screen.getByLabelText('Email address'), 'robin@example.test')
    await user.type(screen.getByLabelText('Password'), 'secret-1234-xyz')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Setup token is invalid')
    expect(screen.getByLabelText('Setup token')).toHaveValue('wrong')
  })

  test('without needed setup it goes to the login', async () => {
    server.use(http.get(`${B}/setup`, () => HttpResponse.json({ required: false })))
    showApp('/setup')
    await waitFor(() => expect(location()).toBe('/login'))
  })

  test('the page has no axe violations', async () => {
    const { container } = showApp('/setup')
    await h1('Setup')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('Optional two-factor setup', () => {
  beforeEach(() => { latest = sessionEnroll })

  test('reminder first, without creating a secret; skipping leads to the return target', async () => {
    const user = userEvent.setup()
    const setup = vi.fn()
    server.use(
      http.post(`${B}/auth/totp/setup`, () => { setup(); return HttpResponse.json({ secret: 'X', otpauth_uri: 'otpauth://totp/x' }) }),
      http.post(`${B}/auth/totp/skip`, () => { latest = sessionAdmin; return HttpResponse.json({ stage: 'full' }) }),
    )
    const { container } = showApp('/setup/two-factor?next=%2Faccount')
    expect(await screen.findByText('Two-factor authentication is not set up for your account.')).toBeInTheDocument()
    expect(await axe(container)).toHaveNoViolations()
    await user.click(screen.getByRole('button', { name: 'Skip for now' }))
    await waitFor(() => expect(location()).toBe('/account'))
    expect(setup).not.toHaveBeenCalled()
  })

  test('"Set up now" shows the QR code, skipping stays possible', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/totp/setup`, () => HttpResponse.json({ secret: 'JBSWY3DP', otpauth_uri: 'otpauth://totp/x?secret=JBSWY3DP' })))
    showApp('/setup/two-factor')
    await user.click(await screen.findByRole('button', { name: 'Set up now' }))
    expect(await screen.findByText('JBSWY3DP')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeInTheDocument()
  })

  test('made mandatory in the meantime: skipping fails and the setup starts', async () => {
    const user = userEvent.setup()
    server.use(
      http.post(`${B}/auth/totp/setup`, () => HttpResponse.json({ secret: 'JBSWY3DP', otpauth_uri: 'otpauth://totp/x?secret=JBSWY3DP' })),
      http.post(`${B}/auth/totp/skip`, () => {
        latest = { ...sessionEnroll, two_factor_required: true }
        return problem(403, 'Two-factor authentication is required', 'two_factor_mandatory')
      }),
    )
    showApp('/setup/two-factor')
    await user.click(await screen.findByRole('button', { name: 'Skip for now' }))
    expect(await screen.findByText('JBSWY3DP')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Skip for now' })).not.toBeInTheDocument()
  })
})

describe('Two-factor setup', () => {
  const SECRET = 'JBSWY3DPEHPK3PXQ'
  const CODES = ['aaaa-1111-zzzz', 'bbbb-2222-yyyy']
  let readCache = () => ''
  function Probe() {
    const qc = useQueryClient()
    readCache = () =>
      JSON.stringify({
        q: qc.getQueryCache().getAll().map((q) => q.state.data),
        m: qc.getMutationCache().getAll().map((m) => [m.state.data, m.state.variables]),
      })
    return null
  }

  beforeEach(() => {
    latest = { ...sessionEnroll, two_factor_required: true }
    server.use(
      http.post(`${B}/auth/totp/setup`, () => HttpResponse.json({ secret: SECRET, otpauth_uri: `otpauth://totp/moni:robin?secret=${SECRET}&issuer=moni` })),
      http.post(`${B}/auth/totp/confirm`, async ({ request }) => {
        expect(await request.json()).toEqual({ code: '654321' })
        return HttpResponse.json({ recovery_codes: CODES })
      }),
    )
  })

  test('the QR code is an img with alt text, the secret is text next to it', async () => {
    showApp('/setup/two-factor')
    const image = await screen.findByRole('img', { name: 'QR code for the authenticator app' })
    await waitFor(() => expect(image).toHaveAttribute('src', expect.stringMatching(/^data:image\//)))
    expect(screen.getByText(SECRET)).toBeInTheDocument()
    expect(screen.getByText('Secret to type in')).toBeInTheDocument()
  })

  test('recovery codes: Continue only after confirmation; after leaving no longer in the DOM or cache', async () => {
    const user = userEvent.setup()
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'info'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    showApp('/setup/two-factor', <Probe />)
    await user.type(await screen.findByLabelText('Code from the app'), '654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(CODES[0]!)).toBeInTheDocument()
    expect(screen.getByText(CODES[1]!)).toBeInTheDocument()
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument()
    const next = screen.getByRole('button', { name: 'Continue' })
    expect(next).toBeDisabled()
    expect(location()).toBe('/setup/two-factor')

    await user.click(screen.getByRole('checkbox', { name: 'I have stored the codes safely' }))
    latest = sessionAdmin
    await user.click(next)
    await waitFor(() => expect(location()).toBe('/'))

    expect(document.body.textContent).not.toContain(CODES[0])
    expect(document.body.textContent).not.toContain(SECRET)
    await waitFor(() => {
      const cache = readCache()
      expect(cache).not.toContain(CODES[0])
      expect(cache).not.toContain(SECRET)
      expect(cache).not.toContain('otpauth')
      expect(cache).not.toContain('654321')
    })
    for (const memory of [localStorage, sessionStorage]) expect(JSON.stringify({ ...memory })).not.toContain(CODES[0])
    for (const l of logs) expect(JSON.stringify(l.mock.calls)).not.toContain(CODES[0])
  })

  test('codes stay visible after a focus change even when the session reports full; focuses the heading', async () => {
    const user = userEvent.setup()
    showApp('/setup/two-factor')
    await user.click(await screen.findByLabelText('Code from the app'))
    await user.paste('654 321')
    expect(screen.getByLabelText('Code from the app')).toHaveValue('654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(CODES[0]!)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Recovery codes' })).toHaveFocus()
    latest = sessionAdmin
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true) })
    await new Promise((r) => setTimeout(r, 150)) // wait for the session refetch
    expect(location()).toBe('/setup/two-factor')
    expect(screen.getByText(CODES[0]!)).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'I have stored the codes safely' }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(location()).toBe('/'))
  })

  test('a user with stage full without open codes is redirected', async () => {
    latest = sessionAdmin
    showApp('/setup/two-factor')
    await waitFor(() => expect(location()).toBe('/'))
  })

  test('a wrong code shows the API detail; the setup stays', async () => {
    const user = userEvent.setup()
    server.use(http.post(`${B}/auth/totp/confirm`, () => problem(400, 'Invalid code.')))
    showApp('/setup/two-factor')
    await user.type(await screen.findByLabelText('Code from the app'), '000000')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid code.')
    expect(screen.getByLabelText('Code from the app')).toHaveValue('000000')
    expect(screen.getByText(SECRET)).toBeInTheDocument()
  })

  test('the page has no axe violations', async () => {
    const user = userEvent.setup()
    const { container } = showApp('/setup/two-factor')
    await screen.findByText(SECRET)
    expect(await axe(container)).toHaveNoViolations()
    await user.type(screen.getByLabelText('Code from the app'), '654321')
    await user.click(screen.getByRole('button', { name: 'Confirm' }))
    await screen.findByText(CODES[0]!)
    expect(await axe(container)).toHaveNoViolations()
  })
})
