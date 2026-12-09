import { Fragment, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router'
import { t } from '../strings/en'

export interface Brotkrume { text: string; to?: string }
export interface Reiter { to: string; text: string; end?: boolean; zusatz?: string }

const REITER = 'flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-4 text-muted aria-[current=page]:border-accent aria-[current=page]:text-text'

// Einheitlicher Kopf aller Seiten: Brotkrumen, Titel, Aktionen, Meta-Zeile und Reiter in einem Block mit Unterkante.
export function Seitenkopf({ titel, brotkrumen, reiter, reiterLabel, aktionen, unter }: {
  titel: ReactNode
  brotkrumen?: Brotkrume[]
  reiter?: Reiter[]
  reiterLabel?: string
  aktionen?: ReactNode
  unter?: ReactNode
}) {
  return (
    <header className={`flex flex-col gap-2 border-b border-border${reiter ? '' : ' pb-3'}`}>
      {brotkrumen && (
        <nav aria-label={t('rahmen.brotkrumen')} className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
          {brotkrumen.map((b, i) => (
            <Fragment key={i}>
              {i > 0 && <span aria-hidden="true">/</span>}
              {b.to ? <Link to={b.to} className="rounded-sm hover:text-text focus-visible:outline-2 focus-visible:outline-accent">{b.text}</Link>
                : <span {...(i === brotkrumen.length - 1 && { 'aria-current': 'page' as const })}>{b.text}</span>}
            </Fragment>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 tabIndex={-1} className="m-0 text-2xl leading-tight font-medium">{titel}</h1>
        {aktionen && <div className="flex flex-wrap items-center justify-end gap-2">{aktionen}</div>}
      </div>
      {unter}
      {reiter && (
        <nav aria-label={reiterLabel} className="-mb-px flex flex-wrap gap-1">
          {reiter.map((r) => (
            <NavLink key={r.to} to={r.to} end={r.end} className={REITER}>
              {r.text}
              {r.zusatz && <span className="num text-sm">{r.zusatz}</span>}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  )
}
