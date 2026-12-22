import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createQueryClient, queryKeys } from '../api/queries'
import { ApiError, api, setExpiry, setCsrf } from '../api/client'
import type { Session, SessionUser, Stage } from '../api/types'
import { useAppearance } from '../ui/Appearance'

// Why the session ended here: expired leads to sign-in with a notice and return target, signedOut without.
// unconfirmed: the manager did not confirm the sign-out (timeout, network error); it leads to sign-in with a warning.
type End = 'expired' | 'signedOut' | 'unconfirmed'

interface SessionValue {
  stage: Stage
  user: SessionUser | null
  csrf: string
  statusPage: boolean // the status page is switched on
  twoFactorRequired: boolean
  load: boolean
  error: ApiError | null // the first session fetch failed with something other than 401
  end: End | null
  retryNow: () => void
  signOut: () => Promise<void>
}
const SIGNOUT_TIMEOUT_MS = 10_000
const ContextValue = createContext<SessionValue | null>(null)

// Open redirect protection: only paths inside this application.
// The URL parser silently removes control characters (tab, CR, LF); that would turn "/\t/evil" into a foreign target.
// eslint-disable-next-line no-control-regex
const INVALID = /[\u0000-\u001F\u007F\\]/
export function safeTarget(next: string | null): string | null {
  if (!next || !next.startsWith('/') || INVALID.test(next)) return null
  try {
    const u = new URL(next, location.origin)
    const target = u.pathname + u.search + u.hash
    // "/.//evil" becomes "//evil": after normalising, no protocol-relative target may remain.
    return u.origin === location.origin && target.startsWith('/') && !/^\/[/\\]/.test(target) ? target : null
  } catch {
    return null
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [qc] = useState(() => createQueryClient())
  return (
    <QueryClientProvider client={qc}>
      <Inner>{children}</Inner>
    </QueryClientProvider>
  )
}

function Inner({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: queryKeys.session,
    retry: false, // show errors at once, the button handles retrying
    queryFn: async (): Promise<Session | null> => {
      try {
        const s = await api.get<Session>('/auth/session')
        setCsrf(s.csrf_token)
        return s
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 401) throw e
        setCsrf('')
        return null // 401 on /auth/session means: no session (stage none); the client reports an expiry itself
      }
    },
  })

  // Appearance belongs to the account: after sign-in the stored choice also applies on this device.
  const { set } = useAppearance()
  const fromAccount = q.data?.user.appearance
  useEffect(() => { if (fromAccount) set(fromAccount) }, [fromAccount, set])

  const load = q.isPending
  const stage: Stage = q.data?.stage ?? 'none'
  const [end, setEnd] = useState<End | null>(null)
  const [previous, setPrevious] = useState(stage)
  if (stage !== previous) { // state from the previous render: the reason applies until the next sign-in
    setPrevious(stage)
    if (stage !== 'none') setEnd(null)
  }
  const active = useRef(stage) // for the expiry callback outside rendering
  useEffect(() => { active.current = stage })

  // The guard is the only navigation source: first record the reason, then stage none; that way it builds the target in one step.
  const finish = useCallback((reason: End) => {
    flushSync(() => setEnd(reason))
    setCsrf('')
    // Discard everything. The session query stays as a shell (value null = stage none), because its observer would otherwise hang on a deleted query.
    qc.setQueryData(queryKeys.session, null)
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== queryKeys.session[0] })
    qc.getMutationCache().clear()
    active.current = 'none'
  }, [qc])

  const signingOut = useRef(false) // a 401 during sign-out (including on the logout itself) is not an expiry
  useEffect(() => {
    setExpiry(() => { if (active.current !== 'none' && !signingOut.current) finish('expired') })
    return () => setExpiry(() => {})
  }, [finish])

  const signOut = useCallback(async () => {
    signingOut.current = true
    let confirmed = true
    try {
      await api.post('/auth/logout', undefined, { signal: AbortSignal.timeout(SIGNOUT_TIMEOUT_MS) })
    } catch (e) {
      // Locally we always sign out. If the manager does not answer, the server session (HttpOnly cookie) stays valid,
      // and a reload signs in again. The sign-in page shows that. A 401 means: the session was already gone on the server.
      confirmed = e instanceof ApiError && e.status === 401
    } finally {
      signingOut.current = false
    }
    finish(confirmed ? 'signedOut' : 'unconfirmed')
  }, [finish])

  const value = useMemo<SessionValue>(
    () => ({
      stage,
      user: q.data?.user ?? null,
      csrf: q.data?.csrf_token ?? '',
      statusPage: q.data?.status_page ?? true,
      twoFactorRequired: q.data?.two_factor_required ?? true,
      load: load,
      error: q.data === undefined && q.error instanceof ApiError ? q.error : null,
      end: end,
      retryNow: () => void q.refetch(),
      signOut: signOut,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- q.refetch is stable, q itself changes on every render
    [stage, q.data, q.error, load, end, signOut],
  )
  return <ContextValue value={value}>{children}</ContextValue>
}

export function useSession() {
  const k = use(ContextValue)
  if (!k) throw new Error('SessionProvider missing')
  return k
}
