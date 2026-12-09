import { t } from '../strings/en'

const BASE = '/api/v1'

export class ApiError extends Error {
  readonly status: number
  readonly detail: string
  readonly code: string | null // stable error code from the problem details; missing for errors from FastAPI itself
  constructor(status: number, detail: string, code: string | null = null) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
    this.code = code
  }
}

// Memory only (D5): SessionProvider sets the value as soon as /auth/session has answered.
let csrf = ''
export const setCsrf = (value: string) => { csrf = value }

// P6-R13: one rule for all requests. Every 401 means "session expired", except a wrong factor/password and pairing errors (fixed codes).
const NO_EXPIRY = new Set(['pairing_token_invalid', 'sign_in_failed'])
let onExpiry = () => {}
export const setExpiry = (f: () => void) => { onExpiry = f }

type Param = string | number | boolean | undefined | readonly string[]

const unexpected = (status: number) => new ApiError(status, t('error.unexpected', { status }))

interface Options { signal?: AbortSignal }

async function request<T>(method: string, path: string, body?: unknown, params?: Record<string, Param>, opt?: Options): Promise<T> {
  // jsdom/Node fetch need an absolute URL; in the browser it equals the relative path (same origin).
  const url = new URL(BASE + path, location.origin)
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined) continue
    for (const x of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(x))
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf

  let res: Response
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', signal: opt?.signal, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiError(0, t('error.network'))
  }

  if (!res.ok) {
    let error = unexpected(res.status)
    if (res.headers.get('content-type')?.includes('application/problem+json')) {
      const p: unknown = await res.json().catch(() => null)
      const { detail, code } = (p ?? {}) as { detail?: unknown; code?: unknown }
      if (typeof detail === 'string') error = new ApiError(res.status, detail, typeof code === 'string' ? code : null)
    }
    if (error.status === 401 && !NO_EXPIRY.has(error.code ?? '')) onExpiry()
    throw error
  }
  if (res.status === 204) return undefined as T
  try {
    return (await res.json()) as T
  } catch {
    throw unexpected(res.status)
  }
}

export const api = {
  get: <T>(path: string, params?: Record<string, Param>, opt?: Options) => request<T>('GET', path, undefined, params, opt),
  post: <T>(path: string, body?: unknown, opt?: Options) => request<T>('POST', path, body, undefined, opt),
  put: <T>(path: string, body?: unknown, opt?: Options) => request<T>('PUT', path, body, undefined, opt),
  patch: <T>(path: string, body?: unknown, opt?: Options) => request<T>('PATCH', path, body, undefined, opt),
  delete: (path: string, opt?: Options) => request<void>('DELETE', path, undefined, undefined, opt),
}
