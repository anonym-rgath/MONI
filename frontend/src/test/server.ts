import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import type { Session } from '../api/types'

export const BASE = '/api/v1'

export const problem = (status: number, detail: string, code?: string) =>
  HttpResponse.json({ type: 'about:blank', title: 'Error', status, detail, ...(code && { code }) }, { status, headers: { 'Content-Type': 'application/problem+json' } })

export const sessionResponse = (s: Session | null) =>
  http.get(`${BASE}/auth/session`, () => (s ? HttpResponse.json(s) : problem(401, 'Not signed in')))

// Default: not signed in. Tests override with server.use(...).
export const server = setupServer(
  sessionResponse(null),
  http.get(`${BASE}/setup`, () => HttpResponse.json({ required: false })),
  http.get(`${BASE}/info`, () => HttpResponse.json({ version: '3.0.3' })),
  http.get(`${BASE}/servers`, () => HttpResponse.json([])),
  http.get(`${BASE}/alerts`, () => HttpResponse.json([])),
  http.get(`${BASE}/alert-rules`, () => HttpResponse.json([])),
  http.get(`${BASE}/checks`, () => HttpResponse.json([])),
  http.get(`${BASE}/auth/oidc`, () => HttpResponse.json({ providers: [] })),
  http.put(`${BASE}/account/appearance`, () => new HttpResponse(null, { status: 204 })),
)
