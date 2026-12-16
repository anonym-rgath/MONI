import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Check, CheckConfig, CheckKind } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Checkbox, Selection } from '../alerts/fields'

const KINDS: [CheckKind, 'checks.kindHttp' | 'checks.kindTcp' | 'checks.kindPing' | 'checks.kindDns'][] = [
  ['http', 'checks.kindHttp'], ['tcp', 'checks.kindTcp'], ['ping', 'checks.kindPing'], ['dns', 'checks.kindDns'],
]
const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS']
const optional = (s: string) => (s.trim() === '' ? null : s.trim())
const norm = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))

export function CheckForm({ check, onDone }: { check: Check | null; onDone: () => void }) {
  const qc = useQueryClient()
  const servers = useServer().data ?? []
  const c = check?.config ?? {}
  const [name, setName] = useState(check?.name ?? '')
  const [kind, setKind] = useState<CheckKind>(check?.kind ?? 'http')
  const [target, setTarget] = useState(check?.target ?? '')
  const [status, setStatus] = useState(c.expected_status ?? '200-399')
  const [keyword, setKeyword] = useState(c.keyword ?? '')
  const [verify, setVerify] = useState(c.verify_tls ?? true)
  const [redirects, setRedirects] = useState(c.follow_redirects ?? true)
  const [tls, setTls] = useState(c.tls ?? false)
  const [recordType, setRecordType] = useState(c.record_type ?? 'A')
  const [dnsServer, setDnsServer] = useState(c.server ?? '')
  const [expected, setExpected] = useState(c.expected ?? '')
  const [every, setEvery] = useState(String(check?.interval_seconds ?? 60))
  const [limit, setLimit] = useState(String(check?.timeout_seconds ?? 10))
  const [serverId, setServerId] = useState(check?.server_id == null ? '' : String(check.server_id))
  const [active, setActive] = useState(check?.enabled ?? true)

  function config(): CheckConfig {
    if (kind === 'http') return { expected_status: status.trim(), keyword: optional(keyword), verify_tls: verify, follow_redirects: redirects }
    if (kind === 'tcp') return { tls, verify_tls: verify }
    if (kind === 'dns') return { record_type: recordType, server: optional(dnsServer), expected: optional(expected) }
    return {}
  }

  async function send() {
    const fresh = {
      name: name.trim(), kind, target: target.trim(), config: config(), interval_seconds: Number(every),
      timeout_seconds: Number(limit), server_id: serverId ? Number(serverId) : null, enabled: active,
    }
    if (!check) await api.post('/checks', fresh)
    else {
      // PATCH only with changed fields; the API requires at least one.
      const changed = Object.fromEntries(Object.entries(fresh).filter(([k, v]) => norm(v) !== norm(check[k as keyof typeof fresh])))
      if (Object.keys(changed).length > 0) await api.patch(`/checks/${check.id}`, changed)
    }
    await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.checks }), qc.invalidateQueries({ queryKey: queryKeys.alerts })])
    onDone()
  }

  return (
    <Form onSubmit={send} submit={t('checks.save')}>
      <Field label={t('checks.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
      <Selection label={t('checks.fKind')} value={kind} onChange={(e) => setKind(e.target.value as CheckKind)}>
        {KINDS.map(([k, text]) => <option key={k} value={k}>{t(text)}</option>)}
      </Selection>
      {kind === 'http' && (
        <>
          <Field label={t('checks.fUrl')} type="url" value={target} onChange={(e) => setTarget(e.target.value)} required maxLength={2048} autoComplete="off" spellCheck={false} placeholder="https://www.example.org/health" />
          <Field label={t('checks.fStatus')} notice={t('checks.fStatusHint')} value={status} onChange={(e) => setStatus(e.target.value)} required maxLength={64} spellCheck={false} />
          <Field label={t('checks.fKeyword')} notice={t('checks.fKeywordHint')} value={keyword} onChange={(e) => setKeyword(e.target.value)} maxLength={128} spellCheck={false} />
          <Checkbox label={t('checks.fVerify')} checked={verify} onChange={setVerify} />
          <Checkbox label={t('checks.fRedirects')} checked={redirects} onChange={setRedirects} />
        </>
      )}
      {kind === 'tcp' && (
        <>
          <Field label={t('checks.fHostPort')} notice={t('checks.fHostPortHint')} value={target} onChange={(e) => setTarget(e.target.value)} required maxLength={300} autoComplete="off" spellCheck={false} />
          <Checkbox label={t('checks.fTls')} checked={tls} onChange={setTls} />
          {tls && <Checkbox label={t('checks.fVerify')} checked={verify} onChange={setVerify} />}
        </>
      )}
      {kind === 'ping' && <Field label={t('checks.fHost')} notice={t('checks.fHostHint')} value={target} onChange={(e) => setTarget(e.target.value)} required maxLength={253} autoComplete="off" spellCheck={false} />}
      {kind === 'dns' && (
        <>
          <Field label={t('checks.fDnsName')} value={target} onChange={(e) => setTarget(e.target.value)} required maxLength={253} autoComplete="off" spellCheck={false} />
          <Selection label={t('checks.fRecordType')} value={recordType} onChange={(e) => setRecordType(e.target.value)}>
            {RECORD_TYPES.map((r) => <option key={r} value={r}>{r}</option>)}
          </Selection>
          <Field label={t('checks.fServer')} notice={t('checks.fServerHint')} value={dnsServer} onChange={(e) => setDnsServer(e.target.value)} maxLength={64} autoComplete="off" spellCheck={false} />
          <Field label={t('checks.fExpected')} notice={t('checks.fExpectedHint')} value={expected} onChange={(e) => setExpected(e.target.value)} maxLength={256} spellCheck={false} />
        </>
      )}
      <Field label={t('checks.fInterval')} type="number" min={30} max={3600} value={every} onChange={(e) => setEvery(e.target.value)} required />
      <Field label={t('checks.fTimeout')} type="number" min={1} max={60} value={limit} onChange={(e) => setLimit(e.target.value)} required />
      <Selection label={t('checks.fShownOn')} notice={t('checks.fShownOnHint')} value={serverId} onChange={(e) => setServerId(e.target.value)}>
        <option value="">{t('checks.fManager')}</option>
        {servers.filter((s) => !s.is_local).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Selection>
      <Checkbox label={t('checks.fActive')} checked={active} onChange={setActive} />
    </Form>
  )
}
