import { Fragment, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router'
import { t } from '../strings/en'

export interface Breadcrumb { text: string; to?: string }
export interface Tabs { to: string; text: string; end?: boolean; addition?: string }

// Page sections as pills; the current one is inverse (design system "Navigation").
const TABS = 'feedback flex min-h-11 items-center gap-1.5 rounded-full px-4 font-medium whitespace-nowrap text-text-2 hover:bg-track hover:text-text aria-[current=page]:bg-surface-inverse aria-[current=page]:text-on-inverse md:min-h-9'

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
    <header className="flex flex-col gap-3">
      {breadcrumbs && (
        <nav aria-label={t('frame.breadcrumbs')} className="flex flex-wrap items-center gap-1.5 text-meta text-muted">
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
        <h1 tabIndex={-1} className="m-0 text-[1.75rem] leading-tight font-semibold tracking-tight">{title}</h1>
        {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
      </div>
      {below}
      {tab && (
        <nav aria-label={tabLabel} className="flex max-w-full gap-1 self-start overflow-x-auto rounded-full bg-surface-2 p-1 shadow-[inset_0_0_0_1px_var(--card-border)]">
          {tab.map((r) => (
            <NavLink key={r.to} to={r.to} end={r.end} className={TABS}>
              {r.text}
              {r.addition && <span className="num text-meta opacity-70">{r.addition}</span>}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  )
}
