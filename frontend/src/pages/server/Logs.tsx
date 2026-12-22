import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ApiError, api } from '../../api/client'
import type { LogLines, Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Field } from '../../ui/Field'
import { Loading } from '../../ui/Loading'
import { Notice } from '../../ui/Notice'
import { Selection } from '../alerts/fields'

const LINES = [50, 100, 200, 500]
// with seconds: log lines are often less than a minute apart
const stamp = (iso: string) => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(ms)
}

// Admins only: the last lines of a container or service, read from the host on demand. Nothing is cached (gcTime 0).
export function Logs({ serverId, snapshot }: { serverId: number; snapshot: Snapshot | undefined }) {
  const containers = (snapshot?.containers ?? []).map((c) => c.name).filter((n): n is string => !!n)
  const services = (snapshot?.host?.services ?? []).map((s) => s.name).filter((n): n is string => !!n)
  const [kind, setKind] = useState<'container' | 'service'>(containers.length === 0 && services.length > 0 ? 'service' : 'container')
  const [name, setName] = useState('')
  const [lines, setLines] = useState(100)
  const read = useMutation({
    mutationFn: (q: { kind: string; name: string; lines: number }) => api.get<LogLines>(`/servers/${serverId}/logs`, q),
    gcTime: 0,
  })
  const suggestions = kind === 'container' ? containers : services
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) read.mutate({ kind, name: name.trim(), lines })
  }
  const error = read.error instanceof ApiError ? read.error.detail : read.error ? String(read.error) : null
  return (
    <>
      <p className="m-0 text-sm text-muted">{t('server.logsIntro')}</p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Selection label={t('server.logsKind')} value={kind} onChange={(e) => setKind(e.target.value as 'container' | 'service')}>
          <option value="container">{t('server.logsContainer')}</option>
          <option value="service">{t('server.logsService')}</option>
        </Selection>
        <Field label={t('server.logsName')} value={name} onChange={(e) => setName(e.target.value)} list="log-names"
          required maxLength={128} autoComplete="off" spellCheck={false} />
        <datalist id="log-names">{suggestions.map((n) => <option key={n} value={n} />)}</datalist>
        <Selection label={t('server.logsLines')} value={lines} onChange={(e) => setLines(Number(e.target.value))}>
          {LINES.map((n) => <option key={n} value={n}>{n}</option>)}
        </Selection>
        <Button kind="primary" type="submit" disabled={read.isPending}>{t('server.logsShow')}</Button>
      </form>
      {read.isPending && <Loading text={t('server.logsLoading')} />}
      {error && <Notice kind="error">{t('server.logsError', { text: error })}</Notice>}
      {read.data && (read.data.lines.length === 0 ? <EmptyState text={t('server.logsEmpty')} /> : (
        <section aria-labelledby="logs-h" className="flex flex-col gap-2">
          <h2 id="logs-h" className="m-0 text-title font-semibold tracking-tight">{t('server.logsTitle', { n: read.data.lines.length, name: read.data.name })}</h2>
          <ol aria-label={t('server.logsListLabel')} className="m-0 max-h-[70vh] list-none overflow-auto rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-5">
            {read.data.lines.map((l, i) => (
              <li key={i} className={`whitespace-pre-wrap break-all ${l.stream === 'stderr' || (l.priority !== null && l.priority <= 3) ? 'text-crit-text' : ''}`}>
                {l.time && <time dateTime={l.time} className="mr-2 text-muted">{stamp(l.time)}</time>}{l.text}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </>
  )
}
