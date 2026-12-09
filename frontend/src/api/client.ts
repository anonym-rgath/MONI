import { t } from '../strings/en'

const BASIS = '/api/v1'

export class ApiFehler extends Error {
  readonly status: number
  readonly detail: string
  readonly code: string | null // stabiler Fehlercode aus den Problem Details; fehlt bei Fehlern von FastAPI selbst
  constructor(status: number, detail: string, code: string | null = null) {
    super(detail)
    this.name = 'ApiFehler'
    this.status = status
    this.detail = detail
    this.code = code
  }
}

// Nur im Speicher (D5): die SitzungProvider setzt den Wert, sobald /auth/session geantwortet hat.
let csrf = ''
export const setzeCsrf = (wert: string) => { csrf = wert }

// P6-R13: eine Regel für alle Anfragen. Jede 401 heißt „Sitzung abgelaufen“, außer falschem Faktor/Passwort und Kopplungsfehler (feste Codes).
const KEIN_ABLAUF = new Set(['pairing_token_invalid', 'sign_in_failed'])
let beiAblauf = () => {}
export const setzeAblauf = (f: () => void) => { beiAblauf = f }

type Param = string | number | boolean | undefined | readonly string[]

const unerwartet = (status: number) => new ApiFehler(status, t('fehler.unerwartet', { status }))

interface Optionen { signal?: AbortSignal }

async function anfrage<T>(methode: string, pfad: string, body?: unknown, params?: Record<string, Param>, opt?: Optionen): Promise<T> {
  // jsdom/Node-fetch brauchen eine absolute URL; im Browser ist sie gleich dem relativen Pfad (gleicher Ursprung).
  const url = new URL(BASIS + pfad, location.origin)
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined) continue
    for (const x of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(x))
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (methode !== 'GET') headers['X-CSRF-Token'] = csrf

  let res: Response
  try {
    res = await fetch(url, { method: methode, headers, credentials: 'same-origin', signal: opt?.signal, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiFehler(0, t('fehler.netzwerk'))
  }

  if (!res.ok) {
    let fehler = unerwartet(res.status)
    if (res.headers.get('content-type')?.includes('application/problem+json')) {
      const p: unknown = await res.json().catch(() => null)
      const { detail, code } = (p ?? {}) as { detail?: unknown; code?: unknown }
      if (typeof detail === 'string') fehler = new ApiFehler(res.status, detail, typeof code === 'string' ? code : null)
    }
    if (fehler.status === 401 && !KEIN_ABLAUF.has(fehler.code ?? '')) beiAblauf()
    throw fehler
  }
  if (res.status === 204) return undefined as T
  try {
    return (await res.json()) as T
  } catch {
    throw unerwartet(res.status)
  }
}

export const api = {
  get: <T>(pfad: string, params?: Record<string, Param>, opt?: Optionen) => anfrage<T>('GET', pfad, undefined, params, opt),
  post: <T>(pfad: string, body?: unknown, opt?: Optionen) => anfrage<T>('POST', pfad, body, undefined, opt),
  put: <T>(pfad: string, body?: unknown, opt?: Optionen) => anfrage<T>('PUT', pfad, body, undefined, opt),
  patch: <T>(pfad: string, body?: unknown, opt?: Optionen) => anfrage<T>('PATCH', pfad, body, undefined, opt),
  delete: (pfad: string, opt?: Optionen) => anfrage<void>('DELETE', pfad, undefined, undefined, opt),
}
