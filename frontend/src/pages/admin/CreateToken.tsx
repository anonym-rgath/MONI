import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { OneTimeValues } from '../../ui/OneTimeValues'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'
import { Selection } from '../alerts/fields'

// Form for API tokens (with scope) and agent tokens (without). The plain-text token lives only in this component's state (D5):
// gcTime 0, no setQueryData; the list is only invalidated. On close the component disappears together with the value.
// onShown: from now on a one-time value is visible; the dialog locks until onDone (after confirmation) arrives.
// defaultDays (API tokens only, N7): preset expiry; clearing the field explicitly sends null = "never".
export function CreateToken({ path, withSection, defaultDays = '', titleNew, onCreated, onShown, onDone, onCancel }:
  { path: string; withSection: boolean; defaultDays?: string; titleNew: string; onCreated: () => Promise<unknown>; onShown: () => void; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [range, setRange] = useState('read')
  const [days, setDays] = useState(defaultDays)
  const [value, setValue] = useState<string | null>(null)
  const create = useMutation({ mutationFn: (body: object) => api.post<{ token: string }>(path, body), gcTime: 0 })

  async function send() {
    const res = await create.mutateAsync({ name: name.trim(), ...(withSection && { scope: range }), ...(days ? { expires_days: Number(days) } : defaultDays && { expires_days: null }) })
    setValue(res.token)
    onShown()
    await onCreated()
  }

  if (value !== null) {
    return <OneTimeValues title={titleNew} values={[value]} onDone={onDone} confirmation={t('admin.tokenConfirmation')} filename={t('admin.tokenFile')} />
  }
  return (
    <>
    <Form onSubmit={send} submit={t('admin.createToken')}>
      <Field label={t('admin.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} autoComplete="off" />
      {withSection && (
        <Selection label={t('admin.fScope')} value={range} onChange={(e) => setRange(e.target.value)}>
          <option value="read">{t('admin.scopeRead')}</option>
          <option value="admin">{t('admin.scopeAdmin')}</option>
        </Selection>
      )}
      <Field label={t(defaultDays ? 'admin.fExpiresApi' : 'admin.fExpires')} notice={t(defaultDays ? 'admin.fExpiresApiHint' : 'admin.fExpiresHint')} type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} />
      <p className="m-0 text-sm text-muted">{t('admin.tokenHint')}</p>
    </Form>
    <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}
