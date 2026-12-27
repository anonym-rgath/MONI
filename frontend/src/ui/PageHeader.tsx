import { createContext, Fragment, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, NavLink, useLocation } from 'react-router'
import { t } from '../strings/en'

export interface Breadcrumb { text: string; to?: string }
export interface Tabs { to: string; text: string; end?: boolean; addition?: string }

// Page sections as pills; the current one is inverse (design system "Navigation").
const TABS = 'feedback flex min-h-11 items-center gap-1.5 rounded-full px-4 font-medium whitespace-nowrap text-text-2 hover:bg-track hover:text-text aria-[current=page]:bg-surface-inverse aria-[current=page]:text-on-inverse md:min-h-9'

// Uniform header of all pages (CONTRIBUTING, "Page layout"): title and one sentence on the left, page-wide controls and
// the one primary button on the right, tabs below. breadcrumbs only where there is a level to go back to.
export function PageHeader({ title, intro, breadcrumbs, tab, tabLabel, actions, below, slot }: {
  title: ReactNode
  intro: ReactNode // required, so that no page forgets it; its line stays reserved while a value still loads
  breadcrumbs?: Breadcrumb[]
  tab?: Tabs[]
  tabLabel?: string
  actions?: ReactNode
  below?: ReactNode
  slot?: (el: HTMLElement | null) => void // see Page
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
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h1 tabIndex={-1} className="m-0 text-[1.75rem] leading-tight font-semibold tracking-tight">{title}</h1>
          <p className="m-0 min-h-5 wrap-anywhere text-muted">{intro}</p>
        </div>
        {(actions || slot) && <div ref={slot} className="flex flex-wrap items-center gap-2 empty:hidden sm:justify-end">{actions}</div>}
      </div>
      {below}
      {tab && <TabBar tab={tab} label={tabLabel} />}
    </header>
  )
}

function TabBar({ tab, label }: { tab: Tabs[]; label?: string }) {
  const { pathname } = useLocation()
  const nav = useRef<HTMLElement>(null)
  const counters = tab.filter((r) => r.addition).length
  // On narrow screens the current tab can be scrolled out of view, e.g. after opening its address directly.
  // A tab or counter that loads later pushes the current one away: scroll again, but not when a counter only changes its value.
  useEffect(() => {
    const active = nav.current?.querySelector('[aria-current=page]')
    if (!nav.current || !active) return
    // not scrollIntoView: that would also pull the page back up to the tabs while someone reads further down
    const [bar, current] = [nav.current.getBoundingClientRect(), active.getBoundingClientRect()]
    nav.current.scrollLeft += current.left + current.width / 2 - (bar.left + bar.width / 2)
  }, [pathname, tab.length, counters])
  return (
    <div className="scroll-hint max-w-full self-start rounded-full">
      <nav ref={nav} aria-label={label} className="flex gap-1 overflow-x-auto rounded-full bg-surface-2 p-1 shadow-[inset_0_0_0_1px_var(--card-border)]">
        {tab.map((r) => (
          <NavLink key={r.to} to={r.to} end={r.end} className={TABS}>
            {r.text}
            {r.addition && <span className="num text-meta opacity-70">{r.addition}</span>}
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

const Slot = createContext<HTMLElement | null>(null)

// Header plus content for pages whose tabs or sections share one header: the content puts its button there with PageActions.
export function Page({ children, ...header }: Omit<ComponentProps<typeof PageHeader>, 'slot'> & { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <Slot value={slot}>
      <PageHeader {...header} slot={setSlot} />
      {children}
    </Slot>
  )
}

export function PageActions({ children }: { children: ReactNode }) {
  const slot = useContext(Slot)
  return slot && createPortal(children, slot)
}
