import { useState } from 'react'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { OneTimeValues } from '../../ui/OneTimeValues'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { QrSecret } from '../../ui/QrSecret'
import { Field } from '../../ui/Field'
import { CodeForm } from './CodeForm'

// One-time values (secret, URI, codes) live only in this state (D5).
type Step =
  | { kind: 'uebersicht' }
  | { kind: 'wechselnCode' }
  | { kind: 'wechselnQr'; secret: string; uri: string }
  | { kind: 'neueCodesCode' }
  | { kind: 'codes'; title: string; codes: string[] }

const OVERVIEW: Step = { kind: 'uebersicht' }

export function AccountTwoFactor({ active }: { active: boolean }) {
  const [step, setStep] = useState<Step>(OVERVIEW)
  const [code, setCode] = useState('')
  const back = () => { setStep(OVERVIEW); setCode('') }

  return (
    <div className="flex flex-col gap-4">
      {step.kind === 'uebersicht' && (
        <>
          <p><span className="text-muted">{t('account.status')}: </span>{active ? t('account.enabled') : t('account.notEnabled')}</p>
          {active && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setStep({ kind: 'wechselnCode' })}>{t('account.change')}</Button>
              <Button onClick={() => setStep({ kind: 'neueCodesCode' })}>{t('account.newCodes')}</Button>
            </div>
          )}
        </>
      )}
      {step.kind === 'wechselnCode' && (
        <>
          <p className="text-sm text-muted">{t('account.changeHint')}</p>
          <CodeForm
            label={t('account.currentCode')} notice={t('account.currentCodeHint')} submit={t('account.continue')} onCancel={back}
            onCode={async (c) => {
              const r = await api.post<{ secret: string; otpauth_uri: string }>('/auth/totp/setup', { current_code: c })
              setStep({ kind: 'wechselnQr', secret: r.secret, uri: r.otpauth_uri })
            }}
          />
        </>
      )}
      {step.kind === 'wechselnQr' && (
        <div className="flex flex-col gap-4.5">
          <p>{t('twoFactor.intro')}</p>
          <QrSecret secret={step.secret} uri={step.uri} />
          <Form
            submit={t('twoFactor.confirm')}
            onSubmit={async () => {
              const r = await api.post<{ recovery_codes: string[] }>('/auth/totp/confirm', { code: code.trim() })
              setCode('')
              setStep({ kind: 'codes', title: t('twoFactor.codesTitle'), codes: r.recovery_codes })
            }}
          >
            <Field label={t('twoFactor.code')} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" required className="num" value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, '').slice(0, 6))} />
          </Form>
          <Button onClick={back}>{t('account.cancel')}</Button>
        </div>
      )}
      {step.kind === 'neueCodesCode' && (
        <>
          <Notice>{t('account.newCodesWarning')}</Notice>
          <CodeForm
            label={t('account.currentCode')} notice={t('account.currentCodeHint')} submit={t('account.generate')} onCancel={back}
            onCode={async (c) => {
              const r = await api.post<{ recovery_codes: string[] }>('/account/recovery-codes', { code: c })
              setStep({ kind: 'codes', title: t('account.newCodesTitle'), codes: r.recovery_codes })
            }}
          />
        </>
      )}
      {step.kind === 'codes' && (
        <>
          <p className="text-sm text-muted">{t('twoFactor.codesHint')}</p>
          <OneTimeValues title={step.title} values={step.codes} onDone={back} />
        </>
      )}
    </div>
  )
}
