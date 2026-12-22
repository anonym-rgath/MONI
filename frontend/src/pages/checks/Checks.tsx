import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useChecks, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Check } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t, type StringKey } from '../../strings/en'
import { responseTime } from '../../strings/metrics'
import { Button } from '../../ui/Button'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { Dialog } from '../../ui/Dialog'
import { Confirm, errorText, Message } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { PageHeader } from '../../ui/PageHeader'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Cell, RowHeader, Table } from '../../ui/Table'
import { ago, duration, secondsSince, useNow } from '../../ui/Time'
import { useTitle } from '../../ui/useTitle'
import { useLeaving } from '../../ui/useLeaving'
import { CheckForm } from './CheckForm'

const COLUMNS: Column[] = [
  { id: 'name', label: t('checks.colName'), required: true },
  { id: 'status', label: t('checks.colStatus') },
  { id: 'target', label: t('checks.colTarget') },
  { id: 'response', label: t('checks.colResponse') },
  { id: 'uptime24', label: t('checks.colUptime24') },
  { id: 'uptime30', label: t('checks.colUptime30') },
  { id: 'certificate', label: t('checks.colCertificate') },
  { id: 'lastRun', label: t('checks.colLastRun') },
  { id: 'server', label: t('checks.colServer') },
  { id: 'interval', label: t('checks.colInterval') },
]
const DEFAULTS = ['name', 'status', 'target', 'response', 'uptime24']
const STATUS: Record<Check['status'], [Tone, StringKey]> = {
  up: ['ok', 'checks.statusUp'], down: ['crit', 'checks.statusDown'], pending: ['neutral', 'checks.statusPending'], disabled: ['neutral', 'checks.statusDisabled'],
}
const KIND: Record<Check['kind'], StringKey> = { http: 'checks.kindHttp', tcp: 'checks.kindTcp', ping: 'checks.kindPing', dns: 'checks.kindDns' }
const PERCENT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const percent = (v: number | null) => (v == null ? t('admin.none') : `${PERCENT.format(v)} %`)

export function Checks() {
  useTitle(t('pages.checks'))
  const admin = useSession().user?.role === 'admin'
  const qc = useQueryClient()
  const checks = useChecks()
  const servers = useServer().data ?? []
  const now = useNow()
  const columns = useColumns('checks', COLUMNS, DEFAULTS)
  const span = columns.shown.length + (admin ? 1 : 0)
  const [editing, setEditing] = useState<Check | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Check | null>(null)
  const [message, setMessage] = useState('')
  const serverName = (c: Check) => (c.server_id == null ? servers.find((s) => s.is_local)?.name : servers.find((s) => s.id === c.server_id)?.name) ?? t('admin.none')

  const { leave, entry } = useLeaving(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.alerts })
    return qc.invalidateQueries({ queryKey: queryKeys.checks })
  })
  async function remove(c: Check) {
    await api.delete(`/checks/${c.id}`)
    leave(c.id)
    setMessage(t('checks.deleted', { name: c.name }))
  }

  return (
    <>
      <PageHeader title={t('frame.checks')} />
      <div className="flex flex-col gap-3">
        <Message sticky text={message} />
        {checks.isError && <Notice kind="error">{errorText(checks.error)}</Notice>}
        <Table id="checks-h" title={t('checks.title')} below={t('checks.below')}
          header={[...COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label), ...(admin ? [t('checks.colActions')] : [])]}
          action={(
            <div className="flex flex-wrap items-center gap-2">
              <ColumnPicker all={COLUMNS} columns={columns} />
              {admin && <Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('checks.create')}</Button>}
            </div>
          )}>
          {(checks.isPending || checks.data?.length === 0) && (
            <tr className="border-t border-border"><Cell colSpan={span}>{t(checks.isPending ? 'checks.loading' : 'checks.empty')}</Cell></tr>
          )}
          {checks.data?.map((c) => {
            const [tone, text] = STATUS[c.status]
            return (
              <tr key={c.id} {...entry(c.id)} className="border-t border-border">
                <RowHeader>{c.name}<span className="block text-meta font-normal text-muted">{t(KIND[c.kind])}</span></RowHeader>
                {columns.has('status') && (
                  <td className="px-3 py-3.5">
                    <StatusBadge tone={tone}>{t(text)}</StatusBadge>
                    {c.status === 'down' && c.last_error && <span className="block pt-1 text-meta text-crit-text">{c.last_error}</span>}
                  </td>
                )}
                {columns.has('target') && <td className="max-w-80 px-3 py-3.5 break-all"><code className="code text-meta">{c.target}</code></td>}
                {columns.has('response') && <Cell num>{c.status === 'up' && c.last_seconds != null ? responseTime(c.last_seconds) : t('admin.none')}</Cell>}
                {columns.has('uptime24') && <Cell num>{percent(c.uptime_24h)}</Cell>}
                {columns.has('uptime30') && <Cell num>{percent(c.uptime_30d)}</Cell>}
                {columns.has('certificate') && <Cell num>{c.cert_days_left == null ? t('admin.none') : t('checks.certDays', { n: Math.floor(c.cert_days_left) })}</Cell>}
                {columns.has('lastRun') && <Cell>{c.last_run ? ago(secondsSince(Date.parse(c.last_run), now)) : t('admin.none')}</Cell>}
                {columns.has('server') && <Cell>{serverName(c)}</Cell>}
                {columns.has('interval') && <Cell>{t('checks.every', { duration: duration(c.interval_seconds) })}</Cell>}
                {admin && (
                  <td className="px-3 py-2">
                    <div className="flex gap-2">
                      <Button onClick={() => { setMessage(''); setEditing(c) }}>{t('checks.edit')}<span className="sr-only"> {c.name}</span></Button>
                      <Button onClick={() => { setMessage(''); setDeleting(c) }}>{t('checks.delete')}<span className="sr-only"> {c.name}</span></Button>
                    </div>
                  </td>
                )}
              </tr>
            )
          })}
        </Table>

        <Dialog title={t(editing === 'new' ? 'checks.create' : 'checks.editTitle')} isOpen={editing !== null} onClose={() => setEditing(null)}>
          {editing && <CheckForm check={editing === 'new' ? null : editing} onDone={() => { setEditing(null); setMessage(t('checks.saved')) }} />}
          <Button onClick={() => setEditing(null)}>{t('checks.cancel')}</Button>
        </Dialog>
        <Confirm title={t('checks.deleteTitle')} text={deleting ? t('checks.deleteText', { name: deleting.name }) : ''} action={t('checks.delete')}
          isOpen={deleting !== null} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting!)} />
      </div>
    </>
  )
}
