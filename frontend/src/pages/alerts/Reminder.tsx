import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useReminder } from '../../api/queries'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { Setting } from '../../ui/Setting'
import { errorText, Message } from '../../ui/Messages'

// Only on the channels page (admins): GET and PUT /alert-settings are admin endpoints.
export function Reminder() {
  const qc = useQueryClient()
  const setting = useReminder()
  const [input, setInput] = useState<string | null>(null)
  const [flapInput, setFlapInput] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const value = input ?? (setting.data ? String(setting.data.remind_minutes) : '')
  const flap = flapInput ?? (setting.data?.flap_firings != null ? String(setting.data.flap_firings) : '')

  async function send() {
    setMessage('')
    await api.put('/alert-settings', { remind_minutes: Number(value), ...(flap !== '' ? { flap_firings: Number(flap) } : {}) })
    await qc.invalidateQueries({ queryKey: queryKeys.reminder })
    setInput(null)
    setFlapInput(null)
    setMessage(t('alerts.reminderSaved'))
  }

  return (
    <Setting title={t('alerts.reminderTitle')} text={t('alerts.reminderText')}>
      {setting.isError && <Notice kind="error">{errorText(setting.error)}</Notice>}
      <Form onSubmit={send} submit={t('alerts.saveReminder')}>
        <Field label={t('alerts.reminder')} notice={t('alerts.reminderHint')} type="number" inputMode="numeric" min={0} max={10080} step={1}
          value={value} onChange={(e) => { setInput(e.target.value); setMessage('') }} disabled={setting.isPending} required />
        <Field label={t('alerts.flapping')} notice={t('alerts.flappingHint')} type="number" inputMode="numeric" min={0} max={20} step={1}
          value={flap} onChange={(e) => { setFlapInput(e.target.value); setMessage('') }} disabled={setting.isPending} required />
      </Form>
      <Message text={message} />
    </Setting>
  )
}
