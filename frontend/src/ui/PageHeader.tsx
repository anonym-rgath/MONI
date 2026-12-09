import { Fragment, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router'
import { t } from '../strings/en'

export interface Breadcrumb { text: string; to?: string }
export interface Tabs { to: string; text: string; end?: boolean; addition?: string }

const TABS = 'flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-4 text-muted aria-[current=page]:border-accent aria-[current=page]:text-text'

// Uniform header of all pages: breadcrumbs, title, actions, meta row and tabs in one block with a bottom border.
export function PageHeader({ title, breadcrumbs, tab, tabLabel, actions, below }: {
  title: ReactNode
  breadcrumbs?: Breadcrumb[]
  tab?: Tabs[]
  tabLabel?: string
  actions?: ReactNode
  below?: ReactNode
}) {
  return (
    <header className={`flex flex-col gap-2 border-b border-border${tab ? '' : ' pb-3'}`}>
      {breadcrumbs && (
        <nav aria-label={t('frame.breadcrumbs')} className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
          {breadcrumbs.map((b, i) => (
            <Fragment key={i}>
              {i > 0 && <span aria-hidden="true">/</span>}
              {b.to ? <Link to={b.to} className="rounded-sm hover:text-text focus-visible:outline-2 focus-visible:outline-accent">{b.text}</Link>
                : <span {...(i === breadcrumbs.length - 1 && { 'aria-current': 'page' as const })}>{b.text}</span>}
            </Fragment>
          ))}
        </nav>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 tabIndex={-1} className="m-0 text-2xl leading-tight font-medium">{title}</h1>
        {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      {below}
      {tab && (
        <nav aria-label={tabLabel} className="-mb-px flex flex-wrap gap-1">
          {tab.map((r) => (
            <NavLink key={r.to} to={r.to} end={r.end} className={TABS}>
              {r.text}
              {r.addition && <span className="num text-sm">{r.addition}</span>}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  )
}
