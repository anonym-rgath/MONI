import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { queryKeys, useChannels } from '../../api/queries'
import { ApiError, api } from '../../api/client'
import type { Channel } from '../../api/types'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { useTitle } from '../../ui/useTitle'
import { useLeaving } from '../../ui/useLeaving'
import { Reminder } from './Reminder'
import { ChannelForm, CHANNEL_KINDS } from './ChannelForm'

function target(k: Channel): string {
  if (k.kind === 'email') return t('alerts.targetEmail', { host: String(k.config.host ?? ''), n: Array.isArray(k.config.to) ? k.config.to.length : 0 })
  return k.url_hint ?? ''
}
function kind(k: Channel): string {
  if (k.kind === 'webhook') return t(k.secret_set ? 'alerts.channelWebhookHmac' : 'alerts.channelWebhook')
  if (k.kind === 'email') return t('alerts.channelEmail', { security: k.config.security === 'tls' ? t('alerts.sTls') : t('alerts.sStarttls'), port: String(k.config.port ?? '') })
  const label = CHANNEL_KINDS.find(([id]) => id === k.kind)?.[1]
  return t('alerts.channelPush', { service: label ? t(label) : k.kind })
}

function Card({ channel, entry, onEdit, onDelete }: { channel: Channel; entry: ComponentProps<'li'>; onEdit: () => void; onDelete: () => void }) {
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; error: string | null }>(`/alert-channels/${channel.id}/test`), gcTime: 0 })
  // The result sits in a permanent role="status" region so screen readers announce it.
  const result = test.isPending ? t('alerts.testRunning')
    : test.error ? (test.error instanceof ApiError && test.error.status === 429 ? t('alerts.testTooMany') : errorText(test.error))
    : test.data?.ok ? t('alerts.testOk')
    : test.data ? <><span>{t('alerts.testFailed')}</span> <span>{test.data.error}</span></> : null
  return (
    <li {...entry} className="flex flex-col gap-3 card px-5 py-4.5">
      <div>
        <h3 className="m-0 text-base font-medium">{channel.name}{!channel.enabled && <span className="ml-2 text-sm font-normal text-muted">({t('alerts.channelDisabled')})</span>}</h3>
        <div className="text-sm text-muted">{kind(channel)}</div>
      </div>
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted">{t('alerts.target')}</dt><dd className="code m-0 break-all">{target(channel)}</dd>
        <dt className="text-muted">{t('alerts.reports')}</dt><dd className="m-0">{t(channel.min_severity === 'critical' ? 'alerts.reportsCritical' : 'alerts.reportsAll')}</dd>
        {(channel.kind === 'webhook' || channel.kind === 'email') && <><dt className="text-muted">{t('alerts.secret')}</dt><dd className="m-0">{t(channel.secret_set ? 'alerts.secretYes' : 'alerts.secretNo')}</dd></>}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button disabled={test.isPending} onClick={() => test.mutate()}>{t('alerts.test')}</Button>
        <Button onClick={onEdit}>{t('alerts.editChannel')}<span className="sr-only"> {channel.name}</span></Button>
        <Button onClick={onDelete}>{t('alerts.delete')}<span className="sr-only"> {channel.name}</span></Button>
      </div>
      <div role="status" className="text-sm">{result}</div>
    </li>
  )
}

// Admins only (route with guard); GET /alert-channels never returns secrets.
export function Channels() {
  useTitle(t('pages.alertChannels'))
  const qc = useQueryClient()
  const channels = useChannels()
  const [editing, setEditing] = useState<Channel | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Channel | null>(null)
  const [message, setMessage] = useState('')
  const { leave, entry } = useLeaving(() => qc.invalidateQueries({ queryKey: queryKeys.channels }))
  async function remove(k: Channel) {
    await api.delete(`/alert-channels/${k.id}`)
    leave(k.id)
    setMessage(t('alerts.channelDeleted', { name: k.name }))
  }

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="channels-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="channels-h" className="m-0 text-title font-semibold tracking-tight">{t('alerts.channels')}</h2>
          <Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('alerts.createChannel')}</Button>
        </div>
        <Message sticky text={message} />
        {channels.isError && <Notice kind="error">{errorText(channels.error)}</Notice>}
        {channels.isPending && <Loading text={t('alerts.loading')} />}
        {channels.data?.length === 0 && <EmptyState text={t('alerts.channelsEmpty')} />}
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-4 p-0">
          {channels.data?.map((k) => (
            <Card key={k.id} channel={k} entry={entry(k.id)} onEdit={() => { setMessage(''); setEditing(k) }} onDelete={() => { setMessage(''); setDeleting(k) }} />
          ))}
        </ul>
      </section>
      <Reminder />

      <Dialog title={t(editing === 'new' ? 'alerts.createChannel' : 'alerts.editChannel')} isOpen={editing !== null} onClose={() => setEditing(null)}>
        {editing && <ChannelForm channel={editing === 'new' ? null : editing} onDone={() => { setEditing(null); setMessage(t('alerts.saved')) }} />}
        <Button onClick={() => setEditing(null)}>{t('alerts.cancel')}</Button>
      </Dialog>
      <Confirm title={t('alerts.deleteChannelTitle')} text={deleting ? t('alerts.deleteChannelText', { name: deleting.name }) : ''} action={t('alerts.delete')}
        isOpen={deleting !== null} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting!)} />
    </div>
  )
}
