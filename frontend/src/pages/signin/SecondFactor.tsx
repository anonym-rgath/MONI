import { useState } from 'react'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'
import { useTitle } from '../../ui/useTitle'
import { SignInFrame, Heading } from './SignInFrame'
import { useAfterStep } from './next'

export function SecondFactor() {
  useTitle(t('pages.secondFactor'))
  const afterStep = useAfterStep()
  const [recovery, setRecovery] = useState(false)
  const [code, setCode] = useState('')

  return (
    <SignInFrame>
      <Heading>{t('pages.secondFactor')}</Heading>
      <Form
        submit={t('signIn.signIn')}
        onSubmit={async () => {
          await api.post('/auth/login/mfa', { code: code.trim() })
          await afterStep()
        }}
      >
        {recovery ? (
          <Field
            key="rc"
            label={t('signIn.recoveryCode')}
            notice={t('signIn.recoveryCodeHint')}
            autoComplete="off"
            spellCheck={false}
            required
            className="num"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\s/g, ''))}
          />
        ) : (
          <Field
            key="totp"
            label={t('signIn.appCode')}
            notice={t('signIn.codeHint')}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            required
            className="num text-[1.375rem] tracking-[0.2em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\s/g, '').slice(0, 6))}
          />
        )}
        <Button kind="link" onClick={() => { setRecovery(!recovery); setCode('') }}>
          {t(recovery ? 'signIn.useAppCode' : 'signIn.useRecoveryCode')}
        </Button>
      </Form>
    </SignInFrame>
  )
}
