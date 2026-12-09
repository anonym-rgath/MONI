import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { OneTimeValues } from '../../ui/OneTimeValues'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { QrSecret } from '../../ui/QrSecret'
import { useTitle } from '../../ui/useTitle'
import { SignInFrame, Heading } from './SignInFrame'
import { Protected } from '../../auth/Guard'
import { useAfterStep } from './next'

// As soon as codes are shown, the route keeps the page open: confirm sets the session to full, a refetch (focus change to the password app) would otherwise redirect to /.
export function TwoFactorRoute() {
  const [codesOpen, setCodesOpen] = useState(false)
  return (
    <Protected stage="enroll" isOpen={codesOpen}>
      <TwoFactorSetup onCodes={() => setCodesOpen(true)} onDone={() => setCodesOpen(false)} />
    </Protected>
  )
}

function TwoFactorSetup({ onCodes, onDone }: { onCodes: () => void; onDone: () => void }) {
  useTitle(t('pages.twoFactorSetup'))
  const afterStep = useAfterStep()
  const [code, setCode] = useState('')
  // gcTime 0: secret, URI and codes stay only in this page's state (D5)
  const setup = useMutation({ gcTime: 0, mutationFn: () => api.post<{ secret: string; otpauth_uri: string }>('/auth/totp/setup', {}) })
  const confirm = useMutation({ gcTime: 0, onSuccess: onCodes, mutationFn: (c: string) => api.post<{ recovery_codes: string[] }>('/auth/totp/confirm', { code: c }) })
  const started = useRef(false) // StrictMode runs effects twice; a second setup would invalidate the first secret
  const { mutate } = setup

  useEffect(() => {
    if (started.current) return
    started.current = true
    mutate()
  }, [mutate])

  const codes = confirm.data?.recovery_codes
  return (
    <SignInFrame>
      <Heading>{t('pages.twoFactorSetup')}</Heading>
      {codes ? (
        <div className="flex flex-col gap-4.5">
          <p className="text-sm text-muted">{t('twoFactor.codesHint')}</p>
          {/* after the reload the route releases the page, the guard redirects */}
          <OneTimeValues title={t('twoFactor.codesTitle')} values={codes} onDone={() => void afterStep().then(onDone)} />
        </div>
      ) : setup.isError ? (
        <div className="flex flex-col gap-3">
          <Notice kind="error">{setup.error.message}</Notice>
          <Button onClick={() => mutate()}>{t('guard.retry')}</Button>
        </div>
      ) : !setup.data ? (
        <p role="status">{t('twoFactor.preparing')}</p>
      ) : (
        <div className="flex flex-col gap-4.5">
          <p>{t('twoFactor.intro')}</p>
          <QrSecret secret={setup.data.secret} uri={setup.data.otpauth_uri} />
          <Form submit={t('twoFactor.confirm')} onSubmit={async () => { await confirm.mutateAsync(code.trim()) }}>
            <Field label={t('twoFactor.code')} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" required className="num" value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, '').slice(0, 6))} />
          </Form>
        </div>
      )}
    </SignInFrame>
  )
}
