import { useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { Session } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t } from '../../strings/en'
import { useAppearance, type AppearanceChoice } from '../../ui/Appearance'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { errorText } from '../../ui/Messages'
import { PageHeader } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { AccountTwoFactor } from './AccountTwoFactor'

const CHOICES: { choice: AppearanceChoice; text: 'frame.auto' | 'frame.light' | 'frame.dark'; preview: string }[] = [
  { choice: 'auto', text: 'frame.auto', preview: 'bg-linear-to-r from-preview-light from-50% to-preview-dark to-50%' },
  { choice: 'light', text: 'frame.light', preview: 'bg-preview-light' },
  { choice: 'dark', text: 'frame.dark', preview: 'bg-preview-dark' },
]

export function Account() {
  useTitle(t('pages.account'))
  const { user } = useSession()
  const { pathname } = useLocation()
  if (!user) return null
  return (
    <>
      <PageHeader
        title={t('pages.account')}
        intro={t('account.intro')}
        tab={[
          { to: '/account', text: t('account.tabDetails'), end: true },
          { to: '/account/security', text: t('account.tabSecurity') },
          { to: '/account/settings', text: t('account.tabSettings') },
        ]}
        tabLabel={t('account.tabsLabel')}
      />
      {/* as in the server detail: header and tabs stay, a tab change resets the boundary */}
      <ErrorBoundary key={pathname}><Outlet /></ErrorBoundary>
    </>
  )
}

// Title and sentence on the left, the card on the right; stacked on narrow screens.
function Section({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 text-title font-semibold tracking-tight">{title}</h2>
        <p className="m-0 text-sm text-muted">{text}</p>
      </div>
      <div className="flex flex-col gap-4 card p-5">{children}</div>
    </section>
  )
}

const Rows = ({ rows }: { rows: [string, string][] }) => (
  <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
    {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="m-0">{v}</dd></div>)}
  </dl>
)

export function AccountDetails() {
  const { user } = useSession()
  if (!user) return null
  return (
    <>
      <Section title={t('account.profile')} text={t('account.profileText')}>
        <Rows rows={[[t('account.name'), user.name], [t('account.email'), user.email]]} />
      </Section>
      <Section title={t('account.access')} text={t('account.accessText')}>
        <Rows rows={[
          [t('account.role'), t(user.role === 'admin' ? 'role.admin' : 'role.viewer')],
          [t('account.kind'), t(user.kind === 'oidc' ? 'account.kindOidc' : 'account.kindLocal')],
        ]} />
      </Section>
    </>
  )
}

export function AccountSecurity() {
  const { user } = useSession()
  if (!user) return null
  if (user.kind === 'oidc') return <Notice>{t('account.oidcHint', { provider: t('account.providerGeneric') })}</Notice>
  return (
    <>
      <Section title={t('account.passwordTitle')} text={t('account.passwordText')}><Password /></Section>
      <Section title={t('account.twoFactorTitle')} text={t('account.twoFactorText')}><AccountTwoFactor active={user.totp_enabled} /></Section>
    </>
  )
}

export function AccountSettings() {
  return <Section title={t('account.appearanceTitle')} text={t('account.appearanceText')}><Appearance /></Section>
}

function Password() {
  const [current, setCurrent] = useState('')
  const [fresh, setFresh] = useState('')
  const [done, setDone] = useState(false)
  return (
    <>
      {done && <Notice>{t('account.passwordChanged')}</Notice>}
      <Form
        submit={t('account.passwordTitle')}
        onSubmit={async () => {
          setDone(false)
          await api.post('/account/password', { current_password: current, new_password: fresh })
          setCurrent('')
          setFresh('')
          setDone(true)
        }}
      >
        <Field label={t('account.passwordCurrent')} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field label={t('account.passwordNew')} type="password" autoComplete="new-password" required notice={t('account.passwordHint')} value={fresh} onChange={(e) => setFresh(e.target.value)} />
      </Form>
    </>
  )
}

function Appearance() {
  const { choice, set } = useAppearance()
  const qc = useQueryClient()
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  async function choose(w: AppearanceChoice) {
    const previous = choice
    set(w)
    setMessage(null)
    try {
      await api.put('/account/appearance', { appearance: w })
      qc.setQueryData<Session | null>(queryKeys.session, (s) => s && { ...s, user: { ...s.user, appearance: w } })
      setMessage({ error: false, text: t('account.appearanceSaved') })
    } catch (e) {
      set(previous)
      setMessage({ error: true, text: errorText(e) })
    }
  }
  return (
    <>
    <div role="group" aria-label={t('frame.appearance')} className="grid grid-cols-3 gap-3">
      {CHOICES.map((o) => (
        <label key={o.choice} className="flex min-h-11 cursor-pointer flex-col gap-2 rounded-lg border border-border p-2 has-checked:border-accent has-checked:ring-2 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-accent">
          <span aria-hidden="true" className={`h-12 rounded-md border border-border ${o.preview}`} />
          <span className="flex items-center gap-2">
            <input type="radio" name="appearance" checked={choice === o.choice} onChange={() => void choose(o.choice)} className="size-5 accent-accent" />
            {t(o.text)}
          </span>
        </label>
      ))}
    </div>
    {message?.error && <Notice kind="error">{message.text}</Notice>}
    <p role="status" className="m-0 min-h-5 text-sm text-muted">{message && !message.error ? message.text : ''}</p>
    </>
  )
}
