import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import type { Stage } from '../api/types'
import { t } from '../strings/en'
import { useTitle } from '../ui/useTitle'
import { safeTarget, useSession } from './Session'

const START: Record<Stage, string> = {
  none: '/login',
  mfa: '/login/second-factor',
  enroll: '/setup/two-factor',
  full: '/',
}

function NoPermission() {
  useTitle(t('guard.noPermission'))
  return <h1 tabIndex={-1} className="text-[1.75rem] leading-tight font-semibold tracking-tight">{t('guard.noPermission')}</h1>
}

// Lets through only when the session is exactly in the required stage; otherwise it goes to the matching page of the actual stage.
// open: the page holds unsaved one-time values and stays despite a stage change (left only through its own path).
export function Protected({ stage, requiredRole, isOpen = false, children }: { stage: Stage; requiredRole?: 'admin'; isOpen?: boolean; children: ReactNode }) {
  const s = useSession()
  const { pathname, search } = useLocation()
  if (isOpen) return children
  if (s.load) return <p role="status">{t('guard.loading')}</p>
  if (s.error) {
    return (
      <div role="alert">
        <p>{s.error.detail}</p>
        <button type="button" onClick={s.retryNow} className="min-h-10 cursor-pointer rounded-lg border border-control px-3 text-sm">{t('guard.retry')}</button>
      </div>
    )
  }
  if (s.stage !== stage) {
    const next = safeTarget(new URLSearchParams(search).get('next')) // the return target of the sign-in pages survives every stage change
    if (s.stage === 'full' && next) return <Navigate to={next} replace />
    if (s.stage === 'none' && s.end === 'signedOut') return <Navigate to={START.none} replace />
    if (s.stage === 'none' && s.end === 'unconfirmed') return <Navigate to={`${START.none}?signout=pending`} replace />
    // remember the deep link; on a sign-in page that is its own next target, not the page itself
    const deepLink = s.stage === 'none' ? (stage === 'full' ? safeTarget(pathname + search) : next) : null
    const keep = deepLink ?? (s.stage === 'none' || s.stage === 'full' ? null : next)
    const queryResult = [s.stage === 'none' && s.end === 'expired' ? 'expired=1' : '', keep ? `next=${encodeURIComponent(keep)}` : ''].filter(Boolean).join('&')
    return <Navigate to={queryResult ? `${START[s.stage]}?${queryResult}` : START[s.stage]} replace />
  }
  if (requiredRole && s.user?.role !== requiredRole) return <NoPermission />
  return children
}
