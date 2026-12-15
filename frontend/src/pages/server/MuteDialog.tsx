import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'

type AppearanceChoice = '1' | '4' | 'tomorrow' | 'custom'
const MAX_MS = 30 * 86_400_000
const OPTIONS: { id: AppearanceChoice; text: 'server.mute1' | 'server.mute4' | 'server.muteTomorrow' | 'server.muteCustom' }[] = [
  { id: '1', text: 'server.mute1' }, { id: '4', text: 'server.mute4' }, { id: 'tomorrow', text: 'server.muteTomorrow' }, { id: 'custom', text: 'server.muteCustom' },
]

// Browser local time; datetime-local returns "2026-11-12T08:00" without a zone, new Date reads that as local time.
function target(choice: AppearanceChoice, custom: string, now: number): number {
  if (choice === '1') return now + 3_600_000
  if (choice === '4') return now + 4 * 3_600_000
  if (choice === 'custom') return custom ? new Date(custom).getTime() : NaN
  return tomorrowEight(now)
}

// Next 8 am in local time: before 8 am today, otherwise tomorrow.
export function tomorrowEight(now: number): number {
  const d = new Date(now)
  d.setHours(8, 0, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

function Content({ serverId, onClose, onSuccess }: { serverId: number; onClose: () => void; onSuccess: (bis: number) => void }) {
  const qc = useQueryClient()
  const [choice, setChoice] = useState<AppearanceChoice>('1')
  const [custom, setCustom] = useState('')
  const [error, setError] = useState<string>()

  async function send() {
    const now = Date.now()
    const bis = target(choice, custom, now)
    const message = Number.isNaN(bis) ? t('server.muteMissing') : bis <= now ? t('server.mutePast') : bis > now + MAX_MS ? t('server.muteTooFar') : undefined
    setError(message)
    if (message) return
    // The form shows API errors (422) unchanged.
    await api.put(`/servers/${serverId}/mute`, { until: new Date(bis).toISOString() })
    await qc.invalidateQueries({ queryKey: queryKeys.singleServer(serverId), exact: true })
    void qc.invalidateQueries({ queryKey: queryKeys.server, exact: true })
    onSuccess(bis)
  }

  return (
    <>
      <p className="m-0 text-muted">{t('server.muteText')}</p>
      <Form onSubmit={send} submit={t('server.muteSubmit')}>
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 text-sm font-medium">{t('server.muteDuration')}</legend>
          {OPTIONS.map((o) => (
            <label key={o.id} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="radio" name="duration" value={o.id} checked={choice === o.id} onChange={() => { setChoice(o.id); setError(undefined) }} className="size-5 accent-[var(--primary)]" />
              {t(o.text)}
            </label>
          ))}
        </fieldset>
        {choice === 'custom' && (
          <Field label={t('server.muteTime')} notice={t('server.muteTimeHint')} type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} error={error} />
        )}
      </Form>
      <Button onClick={onClose}>{t('server.cancel')}</Button>
    </>
  )
}

export function MuteDialog({ serverId, isOpen, onClose, onSuccess }: { serverId: number; isOpen: boolean; onClose: () => void; onSuccess: (bis: number) => void }) {
  return (
    <Dialog title={t('server.muteTitle')} isOpen={isOpen} onClose={onClose}>
      <Content serverId={serverId} onClose={onClose} onSuccess={onSuccess} />
    </Dialog>
  )
}
