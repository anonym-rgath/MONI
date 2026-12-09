import { delay, http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test } from 'vitest'
import { server, problem } from '../test/server'
import { ApiError, api, setExpiry, setCsrf } from './client'

afterEach(() => setCsrf(''))

describe('API client', () => {
  test.each([
    ['sign_in_failed', false], ['pairing_token_invalid', false], [undefined, true], ['token_invalid', true],
  ])('401 with code %s signs out: %s (detail irrelevant)', async (code, ab) => {
    let signedOut = false
    setExpiry(() => { signedOut = true })
    server.use(http.get('/api/v1/sonde', () => problem(401, 'Sign-in failed', code)))
    const e = await api.get('/sonde').catch((x: unknown) => x)
    expect(e).toMatchObject({ status: 401, code: code ?? null, detail: 'Sign-in failed' })
    expect(signedOut).toBe(ab)
    setExpiry(() => {})
  })

  test('a write request sends the CSRF header, a read request does not', async () => {
    setCsrf('geheim-1')
    const seen: Record<string, string | null> = {}
    server.use(
      http.get('/api/v1/servers', ({ request }) => {
        seen.get = request.headers.get('X-CSRF-Token')
        return HttpResponse.json([])
      }),
      http.patch('/api/v1/servers/3', async ({ request }) => {
        seen.patch = request.headers.get('X-CSRF-Token')
        seen.body = JSON.stringify(await request.json())
        return HttpResponse.json({ ok: true })
      }),
      http.delete('/api/v1/servers/3', ({ request }) => {
        seen.delete = request.headers.get('X-CSRF-Token')
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await api.get('/servers')
    await api.patch('/servers/3', { enabled: false })
    expect(await api.delete('/servers/3')).toBeUndefined()
    expect(seen).toEqual({ get: null, patch: 'geheim-1', body: '{"enabled":false}', delete: 'geheim-1' })
  })

  test('AbortSignal is passed to fetch: an abort yields ApiError 0', async () => {
    server.use(http.get('/api/v1/servers', async () => { await delay('infinite') }))
    const ac = new AbortController()
    const p = api.get('/servers', undefined, { signal: ac.signal })
    ac.abort()
    await expect(p).rejects.toMatchObject({ status: 0 })
    const already = AbortSignal.abort()
    await expect(api.post('/auth/logout', undefined, { signal: already })).rejects.toMatchObject({ status: 0 })
  })

  test('parameters are appended, lists repeated', async () => {
    let url = ''
    server.use(http.get('/api/v1/servers/1/history', ({ request }) => { url = new URL(request.url).search; return HttpResponse.json({}) }))
    await api.get('/servers/1/history', { metric: 'm', label: ['a:1', 'b:2'], empty: undefined })
    expect(url).toBe('?metric=m&label=a%3A1&label=b%3A2')
  })

  test('problem+json becomes ApiError with detail', async () => {
    server.use(http.post('/api/v1/servers', () => problem(409, 'Name bereits vergeben')))
    const e = await api.post('/servers', {}).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ status: 409, detail: 'Name bereits vergeben', message: 'Name bereits vergeben' })
  })

  test('any other error response yields the fixed text with status', async () => {
    server.use(http.get('/api/v1/servers', () => new HttpResponse('<html>kaputt</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })))
    await expect(api.get('/servers')).rejects.toMatchObject({ status: 502, detail: 'The manager sent an unexpected response (502).' })
  })

  test('network error yields "Manager unreachable."', async () => {
    server.use(http.get('/api/v1/servers', () => HttpResponse.error()))
    await expect(api.get('/servers')).rejects.toMatchObject({ status: 0, detail: 'Manager unreachable.' })
  })
})
