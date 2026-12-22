import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { useAlerts, useChecks, useInfo, useServer } from '../api/queries'
import { useSession } from '../auth/Session'
import { sortRows, state } from '../pages/overview/urgency'
import { kindShort, MARKER } from '../pages/overview/marker'
import { t, type StringKey } from '../strings/en'
import type { Tone } from './StatusBadge'
import { Icon, type IconName } from './Icon'
import { Logo } from './Logo'
import { isAccess } from '../pages/admin/access'

const POINT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit', neutral: 'bg-muted' }
const ADMIN: [string, StringKey, IconName][] = [
  ['/admin/servers', 'pages.servers', 'server'],
  ['/admin/users', 'pages.access', 'users'],
  ['/admin/tokens', 'pages.tokens', 'key'],
  ['/admin/status-page', 'frame.statusPage', 'wifi'],
  ['/admin/audit', 'pages.audit', 'list'],
  ['/admin/import-export', 'pages.importExport', 'box'],
]
// Longer lists would push Administration out of view; the most urgent servers come first.
const MAX_SERVERS = 8
const DOCS = 'https://github.com/anonym-rgath/MONI/tree/v'
// Current item: a raised white pill on the grey sidebar (design system "Navigation").
const entry = 'feedback flex min-h-11 items-center gap-2.5 rounded-xl px-2.5 font-medium text-text-2 hover:bg-surface hover:text-text aria-[current=page]:bg-surface aria-[current=page]:text-text aria-[current=page]:shadow-[0_0_0_1px_var(--card-border),0_2px_6px_var(--raised-shadow)] md:min-h-9.5'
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
  const [all, setAll] = useState(false)
  const version = useInfo().data?.version
  const [manual, setManual] = useState<boolean | null>(null)
  const admin = user?.role === 'admin'
  const adminOpen = manual ?? pathname.startsWith('/admin')
  const list = sortRows(servers, alerts).filter((s) => s.name.toLowerCase().includes(search.trim().toLowerCase()))
  const limited = !search.trim() && list.length > MAX_SERVERS
  // the open server stays in the list, however far down it is
  const shown = limited && !all ? list.filter((s, i) => i < MAX_SERVERS || pathname.split('/', 3).join('/') === `/server/${s.id}`) : list

  const bar = useRef<HTMLElement>(null)
  const sections = useRef<HTMLElement>(null)
  const loaded = servers.length > 0
  // The fixed footer can cover the lower entries: bring the current one, or the section just expanded, into view.
  useEffect(() => {
    if (adminOpen) (sections.current?.querySelector('[aria-current=page]') ?? sections.current)?.scrollIntoView?.({ block: 'nearest' })
  }, [adminOpen, pathname, loaded])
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
      className={`${isOpen ? 'flex' : 'hidden'} drawer fixed inset-y-0 left-0 z-20 w-72 max-w-full flex-col gap-5 overflow-y-auto bg-bg p-3 pt-18 pb-0 tall:scroll-pb-28 md:sticky md:top-0 md:flex md:h-dvh md:w-60 md:shrink-0 md:pt-4`}>
      <div className="px-2 pt-1"><Logo className="h-7" /></div>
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
      </nav>
      <section className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <div id="sidebar-server" className={group}>{t('frame.serverGroup')}</div>
          {admin && (
            <Link to="/admin/servers?pair=1" aria-label={t('admin.pair')} title={t('admin.pair')} onClick={onClose}
              className="feedback grid size-11 place-items-center rounded-lg text-muted hover:bg-surface hover:text-text md:size-8"><Icon name="plus" size={16} /></Link>
          )}
        </div>
        {servers.length === 0 ? (
          <p className="m-0 px-2.5 text-sm text-muted">{t('frame.noServers')}</p>
        ) : (
          <ul aria-labelledby="sidebar-server" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {shown.map((s) => {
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
        {limited && (
          <button type="button" onClick={() => setAll(!all)} className={`${entry} cursor-pointer`}>
            <Icon name="chev" size={16} className={`turn mx-0.5 ${all ? '-rotate-90' : 'rotate-90'}`} />
            {all ? t('frame.fewerServers') : t('frame.allServers', { n: list.length })}
          </button>
        )}
      </section>
      {admin && (
        <div className="flex flex-col gap-0.5">
          <button type="button" aria-expanded={adminOpen} aria-controls="sidebar-admin" onClick={() => setManual(!adminOpen)}
            className={`${entry} w-full cursor-pointer`}>
            <Icon name="shield" />{t('frame.admin')}
            <Icon name="chev" size={16} className={`turn ml-auto ${adminOpen ? 'rotate-90' : ''}`} />
          </button>
          <nav id="sidebar-admin" ref={sections} hidden={!adminOpen} aria-label={t('admin.navLabel')} className="flex flex-col gap-0.5 pl-3">
            {ADMIN.map(([to, text, icon]) => (
              // not NavLink: Users & access stays current on both of its tabs
              <Link key={to} to={to} className={entry} onClick={onClose} aria-current={pathname === to || (to === '/admin/users' && isAccess(pathname)) ? 'page' : undefined}>
                <Icon name={icon} size={16} />{t(text)}
              </Link>
            ))}
          </nav>
        </div>
      )}
      {/* always in view: account, sign-out and the running version; on very low screens it scrolls along, or it would cover the menu */}
      <div className="bottom-0 -mx-3 mt-auto flex flex-col gap-1 border-t border-border bg-bg px-3 pt-2 pb-3 tall:sticky">
        <div className="flex items-center gap-1">
          {user && (
            <NavLink to="/account" className={`${entry} min-w-0 flex-1`} onClick={onClose}>
              <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-[0.6875rem] font-semibold text-on-primary">{initials(user.name)}</span>
              <span className="truncate">{t('frame.user', { name: user.name, role: t(user.role === 'admin' ? 'role.admin' : 'role.viewer') })}</span>
            </NavLink>
          )}
          <button type="button" aria-label={t('frame.signOut')} title={t('frame.signOut')} onClick={() => void signOut()}
            className="feedback grid size-11 shrink-0 cursor-pointer place-items-center rounded-xl text-muted hover:bg-surface hover:text-text md:size-9.5"><Icon name="signout" /></button>
        </div>
        {version && (
          <p className="m-0 flex flex-wrap gap-x-1.5 px-2.5 text-meta text-muted">
            <span className="num">{t('frame.version', { version })}</span>
            <span aria-hidden="true">·</span>
            <a href={`${DOCS}${version}/docs`} target="_blank" rel="noreferrer" className="underline underline-offset-3 hover:text-text">{t('frame.docs')}</a>
          </p>
        )}
      </div>
    </aside>
  )
}
