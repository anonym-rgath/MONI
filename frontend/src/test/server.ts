import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import type { Session } from '../api/types'

export const BASIS = '/api/v1'

export const problem = (status: number, detail: string, code?: string) =>
  HttpResponse.json({ type: 'about:blank', title: 'Fehler', status, detail, ...(code && { code }) }, { status, headers: { 'Content-Type': 'application/problem+json' } })

export const sitzungAntwort = (s: Session | null) =>
  http.get(`${BASIS}/auth/session`, () => (s ? HttpResponse.json(s) : problem(401, 'Nicht angemeldet')))

// Standard: nicht angemeldet. Tests überschreiben mit server.use(...).
export const server = setupServer(
  sitzungAntwort(null),
  http.get(`${BASIS}/setup`, () => HttpResponse.json({ required: false })),
  http.get(`${BASIS}/servers`, () => HttpResponse.json([])),
  http.get(`${BASIS}/alerts`, () => HttpResponse.json([])),
  http.get(`${BASIS}/alert-rules`, () => HttpResponse.json([])),
  http.get(`${BASIS}/auth/oidc`, () => HttpResponse.json({ providers: [] })),
  http.put(`${BASIS}/account/appearance`, () => new HttpResponse(null, { status: 204 })),
)
