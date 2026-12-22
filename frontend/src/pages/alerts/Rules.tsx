import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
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
import { PageActions } from '../../ui/PageHeader'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { Count } from '../../ui/Toolbar'
import { useLeaving } from '../../ui/useLeaving'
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
  const [message, setMessage] = useState('')
  const { leave, entry } = useLeaving(() => {
    void qc.invalidateQueries({ queryKey: queryKeys.alerts })
    return qc.invalidateQueries({ queryKey: queryKeys.rules })
  })
  async function remove(r: Rule) {
    await api.delete(`/alert-rules/${r.id}`)
    leave(r.id)
    setMessage(t('alerts.ruleDeleted', { name: r.name }))
  }

  return (
    <div className="flex flex-col gap-3">
      {admin && <PageActions><Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('alerts.createRule')}</Button></PageActions>}
      <Message sticky text={message} />
      {rules.isError && <Notice kind="error">{errorText(rules.error)}</Notice>}
      <Table single left={<Count n={rules.data?.length} />} id="rules-h" title={t('alerts.rules')} header={[...COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label), ...(admin ? [t('alerts.colActions')] : [])]}
        action={<ColumnPicker all={COLUMNS} columns={columns} />}>
        {(rules.isPending || rules.data?.length === 0) && (
          <tr className="border-t border-border"><Cell colSpan={span}>{t(rules.isPending ? 'alerts.loading' : 'alerts.rulesEmpty')}</Cell></tr>
        )}
        {rules.data?.map((r) => (
          <tr key={r.id} {...entry(r.id)} className="border-t border-border">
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
