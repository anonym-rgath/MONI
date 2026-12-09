import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate, useSearchParams } from 'react-router'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { OidcProvider } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { useTitle } from '../../ui/useTitle'
import { SignInFrame, Heading } from './SignInFrame'
import { useAfterStep } from './next'

const linkClass = 'flex min-h-11 items-center justify-center rounded-lg border border-control font-medium'

export function Login() {
  useTitle(t('pages.login'))
  const [params] = useSearchParams()
  const afterStep = useAfterStep()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const setup = useQuery({ queryKey: queryKeys.setup, retry: false, queryFn: () => api.get<{ required: boolean }>('/setup') })
  const oidc = useQuery({ queryKey: queryKeys.oidcProviders, retry: false, queryFn: () => api.get<{ providers: OidcProvider[] }>('/auth/oidc') })

  if (setup.data?.required) return <Navigate to="/einrichtung" replace />
  const provider = oidc.data?.providers ?? []

  return (
    <SignInFrame>
      <Heading>{t('pages.login')}</Heading>
      <div className="mb-4.5 flex flex-col gap-3">
        {params.get('error') === 'oidc' && <Notice kind="error">{t('signIn.oidcFailed')}</Notice>}
        {params.get('abgelaufen') === '1' && <Notice>{t('signIn.expired')}</Notice>}
        {params.get('abmeldung') === 'offen' && <Notice kind="error">{t('signIn.signOutUnconfirmed')}</Notice>}
      </div>
      {setup.isPending ? (
        <p role="status">{t('guard.loading')}</p>
      ) : (
        <div className="flex flex-col gap-4.5">
          <Form
            submit={t('signIn.continue')}
            onSubmit={async () => {
              // Credentials go straight through the client, never through the mutation cache (D5)
              await api.post('/auth/login', { email, password })
              await afterStep()
            }}
          >
            <Field label={t('signIn.email')} type="email" autoComplete="username" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
            <Field label={t('signIn.password')} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Form>
          {provider.length > 0 && (
            <>
              <div aria-hidden="true" className="flex items-center gap-3 text-[0.8125rem] text-muted">
                <span className="h-px flex-1 bg-border" />{t('signIn.or')}<span className="h-px flex-1 bg-border" />
              </div>
              {provider.map((a) => (
                <a key={a.id} href={`/api/v1/auth/oidc/start?provider=${encodeURIComponent(a.id)}`} className={linkClass}>
                  {t('signIn.withProvider', { label: a.label })}
                </a>
              ))}
            </>
          )}
        </div>
      )}
    </SignInFrame>
  )
}
