import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { useAlerts, useServer } from '../api/queries'
import { useSession } from '../auth/Session'
import { sortRows, state } from '../pages/overview/urgency'
import { kindShort, MARKER } from '../pages/overview/marker'
import { t, type StringKey } from '../strings/en'
import type { Tone } from './StatusBadge'

const POINT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit', neutral: 'bg-muted' }
const ADMIN: [string, StringKey][] = [
  ['/verwaltung/benutzer', 'admin.navUsers'],
  ['/verwaltung/rollen', 'admin.navRoles'],
  ['/verwaltung/tokens', 'admin.navTokens'],
  ['/verwaltung/audit', 'admin.navAudit'],
  ['/verwaltung/anmeldung', 'admin.navSso'],
]
const entry = 'flex min-h-11 items-center gap-2 rounded-lg px-2.5 text-muted hover:bg-surface-2 aria-[current=page]:bg-surface-2 aria-[current=page]:font-medium aria-[current=page]:text-text md:min-h-9'

const Search = ({ value, onChange }: { value: string; onChange: (w: string) => void }) => {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); field.current?.focus() }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  return (
    <div className="relative">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 fill-none stroke-muted" strokeWidth="2" strokeLinecap="round">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
      </svg>
      <input ref={field} type="search" aria-label={t('frame.searchServers')} placeholder={t('frame.searchServers')} value={value} onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full rounded-lg border border-control bg-surface pr-3 pl-9 text-sm md:min-h-9" />
    </div>
  )
}

export function Sidebar({ isOpen, onClose, onCancel }: { isOpen: boolean; onClose: () => void; onCancel: () => void }) {
  const { user, signOut } = useSession()
  const { pathname } = useLocation()
  const servers = useServer().data ?? []
  const alerts = useAlerts().data ?? []
  const openAlerts = alerts.filter((a) => a.state === 'firing').length
  const [search, setSearch] = useState('')
  const [manual, setManual] = useState<boolean | null>(null)
  const admin = user?.role === 'admin'
  const adminOpen = manual ?? pathname.startsWith('/verwaltung')
  const list = sortRows(servers, alerts).filter((s) => s.name.toLowerCase().includes(search.trim().toLowerCase()))

  const bar = useRef<HTMLElement>(null)
  // Only when open (mobile overlay): Escape cancels, Tab and Shift+Tab cycle inside the bar.
  useEffect(() => {
    if (!isOpen) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key !== 'Tab' || !bar.current) return
      const targets = [...bar.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)')].filter((el) => !el.closest('[hidden]'))
      const [firstOne, lastOne] = [targets[0], targets.at(-1)]
      const active = document.activeElement
      if (!bar.current.contains(active) || active === (e.shiftKey ? firstOne : lastOne)) { e.preventDefault(); (e.shiftKey ? lastOne : firstOne)?.focus() }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [isOpen, onCancel])

  return (
    <aside id="seitenleiste" ref={bar} aria-label={t('frame.sidebar')}
      className={`${isOpen ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-20 w-72 max-w-full flex-col gap-4 overflow-y-auto border-r border-border bg-surface p-3 pt-18 md:sticky md:top-0 md:flex md:h-screen md:w-64 md:shrink-0 md:pt-3`}>
      <div className="num flex items-center gap-2.5 px-2.5 pt-1 text-lg font-medium">
        <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-text" />
        <span>{t('app.name')}</span>
      </div>
      <Search value={search} onChange={setSearch} />
      <nav aria-label={t('frame.mainNav')} className="flex flex-col gap-0.5">
        <NavLink to="/" end className={entry} onClick={onClose}>{t('frame.overview')}</NavLink>
        <NavLink to="/alarme" className={entry} onClick={onClose}>
          {t('frame.alerts')}{' '}
          {openAlerts > 0 && (
            <span className="num ml-auto rounded-full bg-crit-bg px-2 text-[0.8125rem] font-medium text-crit">
              {openAlerts} <span className="sr-only">{t('frame.alertsOpen')}</span>
            </span>
          )}
        </NavLink>
      </nav>
      <section className="flex flex-col gap-1">
        <div id="seitenleiste-server" className="px-2.5 text-[0.8125rem] text-muted">{t('frame.serverGroup')}</div>
        {servers.length === 0 ? (
          <p className="m-0 px-2.5 text-sm text-muted">{t('frame.noServers')}</p>
        ) : (
          <ul aria-labelledby="seitenleiste-server" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {list.map((s) => {
              const m = MARKER[state(s, alerts)]
              return (
                <li key={s.id}>
                  <NavLink to={`/server/${s.id}`} className={entry} onClick={onClose}>
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${POINT[m.tone]}`} />
                    <span className="truncate">{s.name}</span>
                    <span className="sr-only">{t(m.text)}</span>
                    <span className="ml-auto shrink-0 text-[0.8125rem] text-muted">{t(kindShort(s))}</span>
                  </NavLink>
                </li>
              )
            })}
          </ul>
        )}
        {admin && <Link to="/verwaltung/server?koppeln=1" className={entry} onClick={onClose}>{t('admin.pair')}</Link>}
      </section>
      {admin && (
        <div className="flex flex-col gap-0.5">
          <button type="button" aria-expanded={adminOpen} aria-controls="seitenleiste-verwaltung" onClick={() => setManual(!adminOpen)}
            className={`${entry} w-full cursor-pointer`}>
            {t('frame.admin')}
            <svg aria-hidden="true" viewBox="0 0 24 24" className={`ml-auto size-4 fill-none stroke-current ${adminOpen ? 'rotate-90' : ''}`} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </button>
          <nav id="seitenleiste-verwaltung" hidden={!adminOpen} aria-label={t('admin.navLabel')} className="flex flex-col gap-0.5 pl-3">
            {ADMIN.map(([to, text]) => <NavLink key={to} to={to} className={entry} onClick={onClose}>{t(text)}</NavLink>)}
          </nav>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
        {user && (
          <NavLink to="/konto" className={entry} onClick={onClose}>
            <span className="truncate">{t('frame.user', { name: user.name, role: t(user.role === 'admin' ? 'role.admin' : 'role.viewer') })}</span>
          </NavLink>
        )}
        <button type="button" onClick={() => void signOut()} className="min-h-11 cursor-pointer rounded-lg border border-control px-3 text-sm md:min-h-10">{t('frame.signOut')}</button>
      </div>
    </aside>
  )
}
