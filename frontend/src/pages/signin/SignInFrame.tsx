import type { ReactNode } from 'react'
import { t } from '../../strings/en'
import { Logo } from '../../ui/Logo'

// Page frame of the sign-in pages: without the app frame, form on the left, a dark showcase panel on the right (from lg).
// No appearance choice here: the pages follow the last choice on this device or the system; the account page sets it.
export function SignInFrame({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh bg-surface lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="flex flex-col px-6 py-8 sm:px-10">
        <Logo className="h-8 self-start" />
        <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">{children}</main>
        <p className="text-meta text-muted">{t('signIn.footer')}</p>
      </div>
      <Showcase />
    </div>
  )
}

export function Heading({ children, lead }: { children: ReactNode; lead?: string }) {
  return (
    <div className="mb-8">
      <h1 tabIndex={-1} className="text-[1.75rem] leading-tight font-semibold tracking-tight sm:text-[2rem]">{children}</h1>
      {lead && <p className="mt-2 text-muted">{lead}</p>}
    </div>
  )
}

// Decorative: a small product preview drawn with the design tokens. Hidden from assistive technology and below lg.
function Showcase() {
  return (
    <div aria-hidden="true" className="hidden p-3 lg:block">
      <div className="signin-showcase relative flex h-full flex-col justify-center overflow-hidden rounded-[28px] bg-feature px-14 py-16 text-on-feature">
        <div className="relative max-w-lg">
          <p className="eyebrow text-muted-feature">{t('signIn.showcaseEyebrow')}</p>
          <p className="mt-4 text-[2.25rem] leading-[1.15] font-semibold tracking-tight">{t('signIn.showcaseTitle')}</p>
          <p className="mt-4 max-w-md text-[0.9375rem] text-muted-feature">{t('signIn.showcaseText')}</p>
        </div>
        <Preview />
      </div>
    </div>
  )
}

const SERVERS = [
  { name: 'web-01', cpu: '23 %', state: 'ok' },
  { name: 'db-01', cpu: '61 %', state: 'warn' },
  { name: 'backup', cpu: '4 %', state: 'ok' },
] as const

function Preview() {
  return (
    <div className="relative mt-12 grid max-w-xl grid-cols-[1.2fr_1fr] gap-3">
      <div className="signin-tile col-span-2 rounded-2xl p-5">
        <div className="flex items-baseline justify-between">
          <span className="text-meta text-muted-feature">CPU · web-01</span>
          <span className="num text-meta text-muted-feature">24 h</span>
        </div>
        <div className="num mt-1 text-[1.75rem] font-semibold">23 %</div>
        <svg viewBox="0 0 400 72" className="mt-3 h-18 w-full" preserveAspectRatio="none">
          <defs>
            <linearGradient id="signin-area" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--data-1)" stopOpacity="0.45" />
              <stop offset="1" stopColor="var(--data-1)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d="M0 58 C25 56 40 40 65 44 S105 62 130 50 165 18 195 26 235 60 265 46 300 10 330 20 370 44 400 30 L400 72 L0 72 Z" fill="url(#signin-area)" />
          <path d="M0 58 C25 56 40 40 65 44 S105 62 130 50 165 18 195 26 235 60 265 46 300 10 330 20 370 44 400 30" fill="none" stroke="var(--data-1)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="signin-tile rounded-2xl p-5">
        <span className="text-meta text-muted-feature">{t('signIn.showcaseServers')}</span>
        <ul className="mt-3 flex flex-col gap-2.5">
          {SERVERS.map((s) => (
            <li key={s.name} className="flex items-center gap-2.5 text-meta">
              <span className={`size-2 rounded-full ${s.state === 'ok' ? 'bg-ok' : 'bg-warn'}`} />
              <span className="flex-1">{s.name}</span>
              <span className="num text-muted-feature">{s.cpu}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="signin-tile flex flex-col rounded-2xl p-5">
        <span className="text-meta text-muted-feature">{t('signIn.showcaseAlerts')}</span>
        <span className="num mt-auto text-[1.75rem] font-semibold">0</span>
        <span className="mt-1 flex items-center gap-2 text-meta text-muted-feature">
          <span className="size-2 rounded-full bg-ok" />{t('signIn.showcaseAllClear')}
        </span>
      </div>
    </div>
  )
}
