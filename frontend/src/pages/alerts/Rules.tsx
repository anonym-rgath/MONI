import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { queryKeys, useRules, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Rule } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { useTitle } from '../../ui/useTitle'
import { duration } from '../../ui/Time'
import { RuleForm } from './RuleForm'
import { condition, thresholdText } from './ruleText'

// Design system "DataTable": name always, four more by default; minimum duration and scope on request.
const COLUMNS: Column[] = [
  { id: 'name', label: t('alerts.rules'), required: true },
  { id: 'condition', label: t('alerts.colFiresWhen') },
  { id: 'warning', label: t('alerts.colWarning') },
  { id: 'critical', label: t('alerts.colCritical') },
  { id: 'duration', label: t('alerts.colDuration') },
  { id: 'appliesTo', label: t('alerts.colAppliesTo') },
  { id: 'active', label: t('alerts.colActive') },
]
const DEFAULTS = ['name', 'condition', 'warning', 'critical', 'active']

export function Rules() {
  useTitle(t('pages.alertRules'))
  const admin = useSession().user?.role === 'admin'
  const qc = useQueryClient()
  const rules = useRules()
  const columns = useColumns('rules', COLUMNS, DEFAULTS)
  const span = columns.shown.length + (admin ? 1 : 0)
  const server = useServer().data ?? []
  const [editing, setEditing] = useState<Rule | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Rule | null>(null)
  const [leaving, setLeaving] = useState<Rule | null>(null) // deleted on the server, the row still fades out
  const leavingRow = useRef<HTMLTableRowElement>(null)
  const [message, setMessage] = useState('')
  async function remove(r: Rule) {
    await api.delete(`/alert-rules/${r.id}`)
    setLeaving(r)
    setMessage(t('alerts.ruleDeleted', { name: r.name }))
  }
  // Runs once the dialog has closed: fade, reload, then move the focus, which would otherwise be lost with the row.
  useEffect(() => {
    if (!leaving) return
    const row = leavingRow.current // null if another reload has already removed it
    const target = row?.nextElementSibling ?? row?.previousElementSibling ?? row?.closest('[role="region"]')
    void (async () => {
      await Promise.allSettled(row?.getAnimations?.().map((a) => a.finished) ?? []) // none with reduced motion; jsdom lacks the method
      void qc.invalidateQueries({ queryKey: queryKeys.alerts })
      await qc.invalidateQueries({ queryKey: queryKeys.rules })
      flushSync(() => setLeaving(null)) // row gone first: the dialog's late close event would pull the focus back to its button
      const active = document.activeElement
      if (target instanceof HTMLElement && (active === document.body || row?.contains(active))) target.focus({ preventScroll: true })
    })()
  }, [leaving, qc])

  return (
    <div className="flex flex-col gap-3">
      {/* stays in view: the deleted row can be far below the top; top-18 clears the mobile header */}
      <div className="sticky top-18 z-1 md:top-2"><Message text={message} /></div>
      {rules.isError && <Notice kind="error">{errorText(rules.error)}</Notice>}
      <Table id="rules-h" title={t('alerts.rules')} header={[...COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label), ...(admin ? [t('alerts.colActions')] : [])]}
        action={(
          <div className="flex flex-wrap items-center gap-2">
            <ColumnPicker all={COLUMNS} columns={columns} />
            {admin && <Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('alerts.createRule')}</Button>}
          </div>
        )}>
        {(rules.isPending || rules.data?.length === 0) && (
          <tr className="border-t border-border"><Cell colSpan={span}>{t(rules.isPending ? 'alerts.loading' : 'alerts.rulesEmpty')}</Cell></tr>
        )}
        {rules.data?.map((r) => (
          <tr key={r.id} ref={leaving?.id === r.id ? leavingRow : undefined} tabIndex={-1} className={`border-t border-border ${leaving?.id === r.id ? 'leave' : ''}`}>
            <RowHeader>{r.name}</RowHeader>
            {columns.has('condition') && <td className="min-w-60 px-3 py-3.5 text-muted">{condition(r)} <code className="code text-meta">{r.metric}</code></td>}
            {columns.has('warning') && <Cell num>{thresholdText(r, r.warning)}</Cell>}
            {columns.has('critical') && <Cell num>{thresholdText(r, r.critical)}</Cell>}
            {columns.has('duration') && <Cell>{r.for_seconds === 0 ? t('alerts.immediately') : duration(r.for_seconds)}</Cell>}
            {columns.has('appliesTo') && <Cell>{r.server_tag ? t('alerts.scopeTag', { tag: r.server_tag }) : r.server_id == null ? t('alerts.allServersLower') : (server.find((s) => s.id === r.server_id)?.name ?? t('alerts.serverNumber', { id: r.server_id }))}</Cell>}
            {columns.has('active') && <Cell><StatusBadge tone={r.enabled ? 'ok' : 'neutral'}>{t(r.enabled ? 'alerts.activeYes' : 'alerts.activeNo')}</StatusBadge></Cell>}
            {admin && (
              <td className="px-3 py-2">
                <div className="flex gap-2">
                  <Button onClick={() => { setMessage(''); setEditing(r) }}>{t('alerts.edit')}<span className="sr-only"> {r.name}</span></Button>
                  <Button onClick={() => { setMessage(''); setDeleting(r) }}>{t('alerts.delete')}<span className="sr-only"> {r.name}</span></Button>
                </div>
              </td>
            )}
          </tr>
        ))}
      </Table>

      <Dialog title={t(editing === 'new' ? 'alerts.createRule' : 'alerts.editRule')} isOpen={editing !== null} onClose={() => setEditing(null)}>
        {editing && <RuleForm rule={editing === 'new' ? null : editing} onDone={() => { setEditing(null); setMessage(t('alerts.saved')) }} />}
        <Button onClick={() => setEditing(null)}>{t('alerts.cancel')}</Button>
      </Dialog>
      <Confirm title={t('alerts.deleteTitle')} text={deleting ? t('alerts.deleteText', { name: deleting.name }) : ''} action={t('alerts.delete')}
        isOpen={deleting !== null} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting!)} />
    </div>
  )
}
