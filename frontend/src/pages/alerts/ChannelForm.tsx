import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { Channel, ChannelKind, Severity } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { PlainTextWarning } from '../../ui/PlainTextWarning'
import { Selection, Section, Checkbox, rows } from './fields'

const text = (v: unknown, fallbackValue = '') => (typeof v === 'string' ? v : fallbackValue)

export const CHANNEL_KINDS: [ChannelKind, StringKey][] = [
  ['webhook', 'alerts.channelWebhook'], ['email', 'alerts.fKindEmail'], ['ntfy', 'alerts.kindNtfy'], ['telegram', 'alerts.kindTelegram'],
  ['discord', 'alerts.kindDiscord'], ['slack', 'alerts.kindSlack'], ['teams', 'alerts.kindTeams'], ['pushover', 'alerts.kindPushover'],
  ['gotify', 'alerts.kindGotify'],
]
const WEBHOOK_HINT: Partial<Record<ChannelKind, StringKey>> = { discord: 'alerts.fDiscordHint', slack: 'alerts.fSlackHint', teams: 'alerts.fTeamsHint' }

// Secrets (URL, HMAC secret, password, tokens, topic, user key) are never prefilled and only sent when the field contains something (D5).
export function ChannelForm({ channel, onDone }: { channel: Channel | null; onDone: () => void }) {
  const qc = useQueryClient()
  const c = channel?.config ?? {}
  const [kind, setKind] = useState<ChannelKind>((channel?.kind as ChannelKind | undefined) ?? 'webhook')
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
  const [serverUrl, setServerUrl] = useState(text(c.server_url))
  const [chatId, setChatId] = useState(text(c.chat_id))
  const [token, setToken] = useState('')
  const [topic, setTopic] = useState('')
  const [userKey, setUserKey] = useState('')
  const [ab, setFrom] = useState<Severity>(channel?.min_severity ?? 'warning')
  const [active, setActive] = useState(channel?.enabled ?? true)
  const edit = channel !== null
  const notice = edit ? t('alerts.fSecretKeep') : undefined
  const required = !edit // secrets are required when creating, kept when left empty on edit

  function fields(): Record<string, unknown> {
    const secret = (key: string, v: string) => (v ? { [key]: v } : {})
    switch (kind) {
      case 'webhook': return { ...secret('url', url), ...secret('hmac_secret', hmac) }
      case 'email': return { host: host.trim(), port: Number(port), security, from_addr: sender.trim(), to: rows(recipients),
        username: users ? users : edit ? null : undefined, ...secret('password', password) }
      case 'ntfy': return { server_url: serverUrl.trim() || null, ...secret('topic', topic.trim()), ...secret('token', token.trim()) }
      case 'telegram': return { chat_id: chatId.trim(), ...secret('token', token.trim()) }
      case 'pushover': return { ...secret('token', token.trim()), ...secret('user_key', userKey.trim()) }
      case 'gotify': return { server_url: serverUrl.trim(), ...secret('token', token.trim()) }
      default: return secret('url', url.trim()) // discord, slack, teams
    }
  }

  async function send() {
    const payload = { name: name.trim(), min_severity: ab, enabled: active, ...fields() }
    if (channel) {
      // PATCH only with what changed, otherwise the audit also names unchanged fields; without a change the request is skipped (the manager rejects empty changes).
      const old: Record<string, unknown> = { name: channel.name, min_severity: channel.min_severity, enabled: channel.enabled,
        host: c.host, port: c.port, security: c.security, from_addr: c.from_addr, to: c.to, username: c.username ?? null,
        server_url: c.server_url ?? null, chat_id: c.chat_id }
      const changed = Object.fromEntries(Object.entries(payload).filter(([k, v]) => v !== undefined && (!(k in old) || JSON.stringify(v) !== JSON.stringify(old[k]))))
      if (Object.keys(changed).length > 0) await api.patch(`/alert-channels/${channel.id}`, changed)
    } else await api.post('/alert-channels', { ...payload, kind })
    await qc.invalidateQueries({ queryKey: queryKeys.channels })
    onDone()
  }

  const secretField = (label: StringKey, value: string, set: (v: string) => void, hint?: StringKey, need = required) => (
    <Field label={t(label)} notice={notice ?? (hint && t(hint))} type="password" value={value} onChange={(e) => set(e.target.value)} required={need} autoComplete="new-password" spellCheck={false} />
  )
  return (
    <Form onSubmit={send} submit={t('alerts.save')}>
      {!edit && (
        <Selection label={t('alerts.fKind')} value={kind} onChange={(e) => setKind(e.target.value as ChannelKind)}>
          {CHANNEL_KINDS.map(([k, label]) => <option key={k} value={k}>{t(label)}</option>)}
        </Selection>
      )}
      <Field label={t('alerts.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
      {kind === 'webhook' && (
        <>
          <Field label={t('alerts.fUrl')} notice={notice} value={url} onChange={(e) => setUrl(e.target.value)} required={required} inputMode="url" autoComplete="off" spellCheck={false} />
          <PlainTextWarning url={url} text="form.plainTextWebhook" confirmed={plainText} onChange={setPlainText} />
          <Field label={t('alerts.fHmac')} notice={notice} type="password" value={hmac} onChange={(e) => setHmac(e.target.value)} autoComplete="new-password" />
        </>
      )}
      {kind === 'email' && (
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
      {(kind === 'ntfy' || kind === 'gotify') && (
        <Field label={t('alerts.fServerUrl')} notice={kind === 'ntfy' ? t('alerts.fNtfyServerHint') : undefined} value={serverUrl} onChange={(e) => setServerUrl(e.target.value)}
          required={kind === 'gotify'} inputMode="url" autoComplete="off" spellCheck={false} placeholder={kind === 'ntfy' ? 'https://ntfy.sh' : 'https://gotify.example.org'} />
      )}
      {kind === 'ntfy' && (
        <>
          {secretField('alerts.fTopic', topic, setTopic, 'alerts.fTopicHint')}
          {secretField('alerts.fAccessToken', token, setToken, undefined, false)}
        </>
      )}
      {kind === 'telegram' && (
        <>
          {secretField('alerts.fBotToken', token, setToken, 'alerts.fBotTokenHint')}
          <Field label={t('alerts.fChatId')} notice={t('alerts.fChatIdHint')} value={chatId} onChange={(e) => setChatId(e.target.value)} required autoComplete="off" spellCheck={false} />
        </>
      )}
      {(kind === 'discord' || kind === 'slack' || kind === 'teams') && secretField('alerts.fWebhookUrl', url, setUrl, WEBHOOK_HINT[kind])}
      {kind === 'pushover' && (
        <>
          {secretField('alerts.fAppToken', token, setToken)}
          {secretField('alerts.fUserKey', userKey, setUserKey)}
        </>
      )}
      {kind === 'gotify' && secretField('alerts.fGotifyToken', token, setToken)}
      <Selection label={t('alerts.fReportsFrom')} value={ab} onChange={(e) => setFrom(e.target.value as Severity)}>
        <option value="warning">{t('alerts.warning')}</option>
        <option value="critical">{t('alerts.critical')}</option>
      </Selection>
      <Checkbox label={t('alerts.fChannelActive')} checked={active} onChange={setActive} />
    </Form>
  )
}
