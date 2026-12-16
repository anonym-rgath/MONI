import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { queryKeys } from '../../api/queries'
import { ApiError, api } from '../../api/client'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { PlainTextWarning } from '../../ui/PlainTextWarning'
import { Button } from '../../ui/Button'
import { OneTimeValues } from '../../ui/OneTimeValues'

// The push token with the lines for the agent's .env, shown once (after adding and after renewing).
export function PushToken({ name, token, onDone }: { name: string; token: string; onDone: () => void }) {
  return <OneTimeValues title={t('admin.pushTokenFor', { name })} intro={t('admin.pushTokenText')} wide
    values={[`MONI_PUSH_URL=${window.location.origin}`, `MONI_PUSH_TOKEN=${token}`]} onDone={onDone}
    confirmation={t('admin.pushTokenConfirmation')} filename={t('admin.pushTokenFile')} />
}


interface Row { id: number; name: string; value: string }

// Content of the pairing dialog. Three ways: pairing code (recommended, mTLS), token with URL (without mTLS), or the
// agent connects to the manager (push token, shown once).
export function Pair({ onDone, onCancel }: { onDone: (pushed?: boolean) => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const [kind, setKind] = useState<'code' | 'token' | 'push'>('code')
  const [pushed, setPushed] = useState<{ name: string; token: string } | null>(null) // one-time value: state only
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [plainText, setPlainText] = useState(false)
  const [header, setHeader] = useState<Row[]>([])
  const [next, setNext] = useState(1)
  const [codeError, setCodeError] = useState<string | undefined>()
  const codeField = useRef<HTMLInputElement>(null)
  useEffect(() => { if (codeError) codeField.current?.focus() }, [codeError]) // make the field error perceivable
  const pair = useMutation({ mutationFn: (body: object) => api.post('/servers', body), gcTime: 0 }) // token and code do not belong in the cache (D5)

  async function send() {
    setCodeError(undefined)
    const body = kind === 'push' ? { name: name.trim(), connection: 'push' }
      : kind === 'code'
      ? { name: name.trim(), pairing_code: code.trim(), ...(url.trim() && { url: url.trim() }) }
      : { name: name.trim(), url: url.trim(), token, ...(header.some((h) => h.name.trim()) && { headers: Object.fromEntries(header.filter((h) => h.name.trim()).map((h) => [h.name.trim(), h.value])) }) }
    let created: { push_token?: string } | undefined
    try {
      created = await pair.mutateAsync(body) as { push_token?: string }
    } catch (e) {
      if (kind === 'code' && e instanceof ApiError && e.code === 'pairing_token_invalid') { setCodeError(e.detail); return } // D8: error at the field, no sign-out
      throw e
    }
    await qc.invalidateQueries({ queryKey: queryKeys.server, exact: true })
    if (kind === 'push' && created?.push_token) { setPushed({ name: name.trim(), token: created.push_token }); return }
    onDone()
  }
  const change = (id: number, field: 'name' | 'value', v: string) => setHeader((h) => h.map((z) => (z.id === id ? { ...z, [field]: v } : z)))

  if (pushed) return <PushToken name={pushed.name} token={pushed.token} onDone={() => onDone(true)} />
  return (
    <>
      <Form onSubmit={send} submit={t(kind === 'push' ? 'admin.addServer' : 'admin.pair')}>
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-medium">{t('admin.pairMethod')}</legend>
          {(['code', 'token', 'push'] as const).map((a) => (
            <label key={a} className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="radio" name="pair-kind" checked={kind === a} onChange={() => { setKind(a); setCodeError(undefined) }} className="size-5 accent-[var(--primary)]" />
              {t(a === 'code' ? 'admin.pairWithCode' : a === 'token' ? 'admin.pairWithToken' : 'admin.pairPush')}
            </label>
          ))}
        </fieldset>
        <Field label={t('admin.fName')} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
        {kind === 'push' ? (
          <p className="m-0 text-sm text-muted">{t('admin.pushIntro')}</p>
        ) : kind === 'code' ? (
          <>
            <Field label={t('admin.fCode')} notice={t('admin.fCodeHint')} error={codeError} ref={codeField} value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="off" spellCheck={false} />
            <Field label={t('admin.fUrlOptional')} notice={t('admin.fUrlOptionalHint')} value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" autoComplete="off" spellCheck={false} />
          </>
        ) : (
          <>
            <Notice>{t('admin.proxyWarning')}</Notice>
            <Field label={t('admin.fUrl')} value={url} onChange={(e) => setUrl(e.target.value)} required inputMode="url" autoComplete="off" spellCheck={false} />
            <PlainTextWarning url={url} text="form.plainTextAgent" confirmed={plainText} onChange={setPlainText} />
            <Field label={t('admin.fToken')} type="password" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" />
            <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
              <legend className="mb-1 p-0 text-sm font-medium">{t('admin.headerTitle')}</legend>
              {header.map((h, i) => (
                <div key={h.id} className="flex flex-wrap items-end gap-2">
                  <Field label={t('admin.headerName', { n: i + 1 })} value={h.name} onChange={(e) => change(h.id, 'name', e.target.value)} autoComplete="off" spellCheck={false} />
                  <Field label={t('admin.headerValue', { n: i + 1 })} type="password" value={h.value} onChange={(e) => change(h.id, 'value', e.target.value)} autoComplete="off" />
                  <Button onClick={() => setHeader((r) => r.filter((z) => z.id !== h.id))}>{t('admin.headerRemove', { n: i + 1 })}</Button>
                </div>
              ))}
              <div><Button onClick={() => { setHeader((r) => [...r, { id: next, name: '', value: '' }]); setNext(next + 1) }}>{t('admin.headerAdd')}</Button></div>
            </fieldset>
          </>
        )}
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}
