import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { Channel, Severity } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { PlainTextWarning } from '../../ui/PlainTextWarning'
import { Selection, Section, Checkbox, rows } from './fields'

const text = (v: unknown, fallbackValue = '') => (typeof v === 'string' ? v : fallbackValue)

// Secrets (URL, HMAC secret, password) are never prefilled and only sent when the field contains something (D5).
export function ChannelForm({ channel, onDone }: { channel: Channel | null; onDone: () => void }) {
  const qc = useQueryClient()
  const c = channel?.config ?? {}
  const [kind, setKind] = useState<'webhook' | 'email'>(channel?.kind === 'email' ? 'email' : 'webhook')
  const [name, setName] = useState(channel?.name ?? '')
  const [url, setUrl] = useState('')
  const [hmac, setHmac] = useState('')
  const [plainText, setPlainText] = useState(false)
  const [host, setHost] = useState(text(c.host))
  const [port, setPort] = useState(String(typeof c.port === 'number' ? c.port : 587))
  const [security, setSecurity] = useState(c.security === 'tls' ? 'tls' : 'starttls')
  const [users, setUser] = useState(text(c.username))
  const [password, setPassword] = useState('')
  const [sender, setSender] = useState(text(c.from_addr))
  const [recipients, setRecipients] = useState(Array.isArray(c.to) ? c.to.join('\n') : '')
  const [ab, setFrom] = useState<Severity>(channel?.min_severity ?? 'warning')
  const [active, setActive] = useState(channel?.enabled ?? true)
  const edit = channel !== null
  const notice = edit ? t('alerts.fSecretKeep') : undefined

  async function send() {
    const shared = { name: name.trim(), min_severity: ab, enabled: active }
    const payload = kind === 'webhook'
      ? { ...shared, ...(url && { url }), ...(hmac && { hmac_secret: hmac }) }
      : { ...shared, host: host.trim(), port: Number(port), security, from_addr: sender.trim(), to: rows(recipients),
          username: users ? users : edit ? null : undefined, ...(password && { password }) }
    if (channel) {
      // PATCH only with what changed, otherwise the audit also names unchanged fields; without a change the request is skipped (the manager rejects empty changes).
      const old: Record<string, unknown> = { name: channel.name, min_severity: channel.min_severity, enabled: channel.enabled,
        host: c.host, port: c.port, security: c.security, from_addr: c.from_addr, to: c.to, username: c.username ?? null }
      const changed = Object.fromEntries(Object.entries(payload).filter(([k, v]) => v !== undefined && (!(k in old) || JSON.stringify(v) !== JSON.stringify(old[k]))))
      if (Object.keys(changed).length > 0) await api.patch(`/alert-channels/${channel.id}`, changed)
    } else await api.post('/alert-channels', { ...payload, kind })
    await qc.invalidateQueries({ queryKey: queryKeys.channels })
    onDone()
  }

  return (
    <Form onSubmit={send} submit={t('alerts.save')}>
      {!edit && (
        <Selection label={t('alerts.fKind')} value={kind} onChange={(e) => setKind(e.target.value as 'webhook' | 'email')}>
          <option value="webhook">{t('alerts.channelWebhook')}</option>
          <option value="email">{t('alerts.fKindEmail')}</option>
        </Selection>
      )}
      <Field label={t('alerts.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
      {kind === 'webhook' ? (
        <>
          <Field label={t('alerts.fUrl')} notice={notice} value={url} onChange={(e) => setUrl(e.target.value)} required={!edit} inputMode="url" autoComplete="off" spellCheck={false} />
          <PlainTextWarning url={url} text="form.plainTextWebhook" confirmed={plainText} onChange={setPlainText} />
          <Field label={t('alerts.fHmac')} notice={notice} type="password" value={hmac} onChange={(e) => setHmac(e.target.value)} autoComplete="new-password" />
        </>
      ) : (
        <>
          <Field label={t('alerts.fHost')} value={host} onChange={(e) => setHost(e.target.value)} required autoComplete="off" spellCheck={false} />
          <Field label={t('alerts.fPort')} type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} required />
          <Selection label={t('alerts.fSecurity')} value={security} onChange={(e) => {
            const fresh = e.target.value
            if (port === (fresh === 'tls' ? '587' : '465')) setPort(fresh === 'tls' ? '465' : '587') // carry the default port
            setSecurity(fresh)
          }}>
            <option value="starttls">{t('alerts.sStarttls')}</option>
            <option value="tls">{t('alerts.sTls')}</option>
          </Selection>
          <Field label={t('alerts.fUser')} value={users} onChange={(e) => setUser(e.target.value)} autoComplete="off" spellCheck={false} />
          <Field label={t('alerts.fPassword')} notice={notice} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          <Field label={t('alerts.fSender')} type="email" value={sender} onChange={(e) => setSender(e.target.value)} required />
          <Section label={t('alerts.fRecipients')} notice={t('alerts.fRecipientsHint')} value={recipients} onChange={(e) => setRecipients(e.target.value)} required spellCheck={false} />
        </>
      )}
      <Selection label={t('alerts.fReportsFrom')} value={ab} onChange={(e) => setFrom(e.target.value as Severity)}>
        <option value="warning">{t('alerts.warning')}</option>
        <option value="critical">{t('alerts.critical')}</option>
      </Selection>
      <Checkbox label={t('alerts.fChannelActive')} checked={active} onChange={setActive} />
    </Form>
  )
}
