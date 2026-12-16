import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { useAlerts, useChecks, useServer } from '../api/queries'
import { useSession } from '../auth/Session'
import { sortRows, state } from '../pages/overview/urgency'
import { kindShort, MARKER } from '../pages/overview/marker'
import { t, type StringKey } from '../strings/en'
import type { Tone } from './StatusBadge'
import { Icon, type IconName } from './Icon'

const POINT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit', neutral: 'bg-muted' }
const ADMIN: [string, StringKey, IconName][] = [
  ['/admin/users', 'admin.navUsers', 'users'],
  ['/admin/roles', 'admin.navRoles', 'shield'],
  ['/admin/tokens', 'admin.navTokens', 'key'],
  ['/admin/audit', 'admin.navAudit', 'list'],
  ['/admin/configuration', 'admin.navConfiguration', 'box'],
  ['/admin/sso', 'admin.navSso', 'link'],
]
// Current item: a raised white pill on the grey sidebar (design system "Navigation").
const entry = 'flex min-h-11 items-center gap-2.5 rounded-xl px-2.5 font-medium text-text-2 hover:bg-surface aria-[current=page]:bg-surface aria-[current=page]:text-text aria-[current=page]:shadow-[0_0_0_1px_var(--card-border),0_2px_6px_var(--raised-shadow)] md:min-h-9.5'
const group = 'eyebrow px-2.5 pb-1 text-muted'

// Two letters for the avatar circle: first letters of the first two words, else the first two letters.
const initials = (name: string) => { const w = name.trim().split(/\s+/); return (w.length > 1 ? w[0]![0]! + w[1]![0]! : name.trim().slice(0, 2)).toUpperCase() }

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
      <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input ref={field} type="search" aria-label={t('frame.searchServers')} placeholder={t('frame.searchServers')} value={value} onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full rounded-xl border border-control bg-surface pr-3 pl-9 md:min-h-9.5" />
    </div>
  )
}

export function Sidebar({ isOpen, onClose, onCancel }: { isOpen: boolean; onClose: () => void; onCancel: () => void }) {
  const { user, signOut } = useSession()
  const { pathname } = useLocation()
  const servers = useServer().data ?? []
  const alerts = useAlerts().data ?? []
  const openAlerts = alerts.filter((a) => a.state === 'firing').length
  const checksDown = (useChecks().data ?? []).filter((c) => c.status === 'down').length
  const [search, setSearch] = useState('')
  const [manual, setManual] = useState<boolean | null>(null)
  const admin = user?.role === 'admin'
  const adminOpen = manual ?? pathname.startsWith('/admin')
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
    <aside id="sidebar" ref={bar} aria-label={t('frame.sidebar')}
      className={`${isOpen ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-20 w-72 max-w-full flex-col gap-5 overflow-y-auto bg-bg p-3 pt-18 md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:pt-4`}>
      <div className="flex items-center gap-2.5 px-2 pt-1 text-[1.0625rem] font-semibold tracking-tight">
        <span aria-hidden="true" className="grid size-7.5 place-items-center rounded-[9px] bg-primary text-brand"><Icon name="activity" size={17} /></span>
        <span>{t('app.name')}</span>
      </div>
      <Search value={search} onChange={setSearch} />
      <nav aria-label={t('frame.mainNav')} className="flex flex-col gap-0.5">
        <NavLink to="/" end className={entry} onClick={onClose}><Icon name="grid" />{t('frame.overview')}</NavLink>
        <NavLink to="/alerts" className={entry} onClick={onClose}>
          <Icon name="bell" />{t('frame.alerts')}{' '}
          {openAlerts > 0 && (
            <span className="num ml-auto rounded-full bg-crit-bg px-2 text-meta font-medium text-crit-text">
              {openAlerts} <span className="sr-only">{t('frame.alertsOpen')}</span>
            </span>
          )}
        </NavLink>
        <NavLink to="/checks" className={entry} onClick={onClose}>
          <Icon name="checkc" />{t('frame.checks')}{' '}
          {checksDown > 0 && (
            <span className="num ml-auto rounded-full bg-crit-bg px-2 text-meta font-medium text-crit-text">
              {checksDown} <span className="sr-only">{t('frame.checksDown')}</span>
            </span>
          )}
        </NavLink>
        <NavLink to="/reports" className={entry} onClick={onClose}>
          <Icon name="activity" />{t('frame.reports')}
        </NavLink>
        <NavLink to="/status" className={entry} onClick={onClose}>
          <Icon name="wifi" />{t('frame.statusPage')}
        </NavLink>
      </nav>
      <section className="flex flex-col gap-1">
        <div id="sidebar-server" className={group}>{t('frame.serverGroup')}</div>
        {servers.length === 0 ? (
          <p className="m-0 px-2.5 text-sm text-muted">{t('frame.noServers')}</p>
        ) : (
          <ul aria-labelledby="sidebar-server" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {list.map((s) => {
              const m = MARKER[state(s, alerts)]
              return (
                <li key={s.id}>
                  <NavLink to={`/server/${s.id}`} className={entry} onClick={onClose}>
                    <span aria-hidden="true" className={`mx-1.25 size-2 shrink-0 rounded-full ${POINT[m.tone]}`} />
                    <span className="truncate">{s.name}</span>
                    <span className="sr-only">{t(m.text)}</span>
                    <span className="ml-auto shrink-0 text-meta font-normal text-muted">{t(kindShort(s))}</span>
                  </NavLink>
                </li>
              )
            })}
          </ul>
        )}
        {admin && <Link to="/admin/servers?pair=1" className={`${entry} text-muted`} onClick={onClose}><Icon name="plus" />{t('admin.pair')}</Link>}
      </section>
      {admin && (
        <div className="flex flex-col gap-0.5">
          <button type="button" aria-expanded={adminOpen} aria-controls="sidebar-admin" onClick={() => setManual(!adminOpen)}
            className={`${entry} w-full cursor-pointer`}>
            <Icon name="shield" />{t('frame.admin')}
            <Icon name="chev" size={16} className={`ml-auto ${adminOpen ? 'rotate-90' : ''}`} />
          </button>
          <nav id="sidebar-admin" hidden={!adminOpen} aria-label={t('admin.navLabel')} className="flex flex-col gap-0.5 pl-3">
            {ADMIN.map(([to, text, icon]) => <NavLink key={to} to={to} className={entry} onClick={onClose}><Icon name={icon} size={16} />{t(text)}</NavLink>)}
          </nav>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-2 pt-3">
        {user && (
          <NavLink to="/account" className={entry} onClick={onClose}>
            <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-[0.6875rem] font-semibold text-on-primary">{initials(user.name)}</span>
            <span className="truncate">{t('frame.user', { name: user.name, role: t(user.role === 'admin' ? 'role.admin' : 'role.viewer') })}</span>
          </NavLink>
        )}
        <button type="button" onClick={() => void signOut()} className="min-h-11 cursor-pointer rounded-xl border border-control bg-surface px-3 font-medium md:min-h-10">{t('frame.signOut')}</button>
      </div>
    </aside>
  )
}
