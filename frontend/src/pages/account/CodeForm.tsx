import { useState } from 'react'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'

// A code from the authenticator app; errors (including a 401 for a wrong code) show the form without touching the session.
export function CodeForm({ label, notice, submit, onCode, onCancel }:
  { label: string; notice?: string; submit: string; onCode: (code: string) => Promise<void>; onCancel: () => void }) {
  const [code, setCode] = useState('')
  return (
    <div className="flex flex-col gap-3">
      <Form submit={submit} onSubmit={() => onCode(code.trim())}>
        <Field label={label} notice={notice} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" required className="num" value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, '').slice(0, 6))} />
      </Form>
      <Button onClick={onCancel}>{t('account.cancel')}</Button>
    </div>
  )
}
