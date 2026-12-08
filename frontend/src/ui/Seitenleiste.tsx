import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { useAlarme, useServer } from '../api/abfragen'
import { useSitzung } from '../auth/Sitzung'
import { sortiere, zustand } from '../seiten/uebersicht/dringlichkeit'
import { artKurz, MARKE } from '../seiten/uebersicht/marke'
import { t, type TextSchluessel } from '../texte/de'
import type { Ton } from './Statusmarke'

const PUNKT: Record<Ton, string> = { ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit', neutral: 'bg-muted' }
const VERWALTUNG: [string, TextSchluessel][] = [
  ['/verwaltung/benutzer', 'verwaltung.navBenutzer'],
  ['/verwaltung/rollen', 'verwaltung.navRollen'],
  ['/verwaltung/tokens', 'verwaltung.navTokens'],
  ['/verwaltung/audit', 'verwaltung.navAudit'],
  ['/verwaltung/anmeldung', 'verwaltung.navAnmeldung'],
]
const eintrag = 'flex min-h-11 items-center gap-2 rounded-lg px-2.5 text-muted hover:bg-surface-2 aria-[current=page]:bg-surface-2 aria-[current=page]:font-medium aria-[current=page]:text-text md:min-h-9'

const Suche = ({ wert, onChange }: { wert: string; onChange: (w: string) => void }) => {
  const feld = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const taste = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); feld.current?.focus() }
    }
    document.addEventListener('keydown', taste)
    return () => document.removeEventListener('keydown', taste)
  }, [])
  return (
    <div className="relative">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 fill-none stroke-muted" strokeWidth="2" strokeLinecap="round">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
      </svg>
      <input ref={feld} type="search" aria-label={t('rahmen.suchen')} placeholder={t('rahmen.suchen')} value={wert} onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full rounded-lg border border-control bg-surface pr-3 pl-9 text-sm md:min-h-9" />
    </div>
  )
}

export function Seitenleiste({ offen, onSchliessen, onAbbrechen }: { offen: boolean; onSchliessen: () => void; onAbbrechen: () => void }) {
  const { user, abmelden } = useSitzung()
  const { pathname } = useLocation()
  const servers = useServer().data ?? []
  const alarme = useAlarme().data ?? []
  const offeneAlarme = alarme.filter((a) => a.state === 'firing').length
  const [suche, setSuche] = useState('')
  const [manuell, setManuell] = useState<boolean | null>(null)
  const admin = user?.role === 'admin'
  const verwaltungOffen = manuell ?? pathname.startsWith('/verwaltung')
  const liste = sortiere(servers, alarme).filter((s) => s.name.toLowerCase().includes(suche.trim().toLowerCase()))

  const leiste = useRef<HTMLElement>(null)
  // Nur offen (mobiles Overlay): Escape bricht ab, Tab und Shift+Tab kreisen innerhalb der Leiste.
  useEffect(() => {
    if (!offen) return
    const taste = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAbbrechen()
      if (e.key !== 'Tab' || !leiste.current) return
      const ziele = [...leiste.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)')].filter((el) => !el.closest('[hidden]'))
      const [erstes, letztes] = [ziele[0], ziele.at(-1)]
      const aktiv = document.activeElement
      if (!leiste.current.contains(aktiv) || aktiv === (e.shiftKey ? erstes : letztes)) { e.preventDefault(); (e.shiftKey ? letztes : erstes)?.focus() }
    }
    document.addEventListener('keydown', taste)
    return () => document.removeEventListener('keydown', taste)
  }, [offen, onAbbrechen])

  return (
    <aside id="seitenleiste" ref={leiste} aria-label={t('rahmen.seitenleiste')}
      className={`${offen ? 'flex' : 'hidden'} fixed inset-y-0 left-0 z-20 w-72 max-w-full flex-col gap-4 overflow-y-auto border-r border-border bg-surface p-3 pt-18 md:sticky md:top-0 md:flex md:h-screen md:w-64 md:shrink-0 md:pt-3`}>
      <div className="num flex items-center gap-2.5 px-2.5 pt-1 text-lg font-medium">
        <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-text" />
        <span>{t('app.name')}</span>
      </div>
      <Suche wert={suche} onChange={setSuche} />
      <nav aria-label={t('rahmen.hauptnavigation')} className="flex flex-col gap-0.5">
        <NavLink to="/" end className={eintrag} onClick={onSchliessen}>{t('rahmen.uebersicht')}</NavLink>
        <NavLink to="/alarme" className={eintrag} onClick={onSchliessen}>
          {t('rahmen.alarme')}{' '}
          {offeneAlarme > 0 && (
            <span className="num ml-auto rounded-full bg-crit-bg px-2 text-[0.8125rem] font-medium text-crit">
              {offeneAlarme} <span className="sr-only">{t('rahmen.alarmeOffen')}</span>
            </span>
          )}
        </NavLink>
      </nav>
      <section className="flex flex-col gap-1">
        <div id="seitenleiste-server" className="px-2.5 text-[0.8125rem] text-muted">{t('rahmen.serverGruppe')}</div>
        {servers.length === 0 ? (
          <p className="m-0 px-2.5 text-sm text-muted">{t('rahmen.keineServer')}</p>
        ) : (
          <ul aria-labelledby="seitenleiste-server" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {liste.map((s) => {
              const m = MARKE[zustand(s, alarme)]
              return (
                <li key={s.id}>
                  <NavLink to={`/server/${s.id}`} className={eintrag} onClick={onSchliessen}>
                    <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${PUNKT[m.ton]}`} />
                    <span className="truncate">{s.name}</span>
                    <span className="sr-only">{t(m.text)}</span>
                    <span className="ml-auto shrink-0 text-[0.8125rem] text-muted">{t(artKurz(s))}</span>
                  </NavLink>
                </li>
              )
            })}
          </ul>
        )}
        {admin && <Link to="/verwaltung/server?koppeln=1" className={eintrag} onClick={onSchliessen}>{t('verwaltung.koppeln')}</Link>}
      </section>
      {admin && (
        <div className="flex flex-col gap-0.5">
          <button type="button" aria-expanded={verwaltungOffen} aria-controls="seitenleiste-verwaltung" onClick={() => setManuell(!verwaltungOffen)}
            className={`${eintrag} w-full cursor-pointer`}>
            {t('rahmen.verwaltung')}
            <svg aria-hidden="true" viewBox="0 0 24 24" className={`ml-auto size-4 fill-none stroke-current ${verwaltungOffen ? 'rotate-90' : ''}`} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 6 6 6-6 6" />
            </svg>
          </button>
          <nav id="seitenleiste-verwaltung" hidden={!verwaltungOffen} aria-label={t('verwaltung.navLabel')} className="flex flex-col gap-0.5 pl-3">
            {VERWALTUNG.map(([to, text]) => <NavLink key={to} to={to} className={eintrag} onClick={onSchliessen}>{t(text)}</NavLink>)}
          </nav>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
        {user && (
          <NavLink to="/konto" className={eintrag} onClick={onSchliessen}>
            <span className="truncate">{t('rahmen.benutzer', { name: user.name, rolle: t(user.role === 'admin' ? 'rolle.admin' : 'rolle.betrachter') })}</span>
          </NavLink>
        )}
        <button type="button" onClick={() => void abmelden()} className="min-h-11 cursor-pointer rounded-lg border border-control px-3 text-sm md:min-h-10">{t('rahmen.abmelden')}</button>
      </div>
    </aside>
  )
}
