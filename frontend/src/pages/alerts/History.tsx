import { useState } from 'react'
import { useAlertHistory, useRules, useServer } from '../../api/queries'
import type { HistoryEntry } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { formatValue, labelText } from '../../strings/metrics'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { Toolbar } from '../../ui/Toolbar'
import { useTitle } from '../../ui/useTitle'
import { local, useNow } from '../../ui/Time'

export const EVENT: Record<string, StringKey> = {
  firing: 'alerts.eventFiring', resolved: 'alerts.eventResolved', changed: 'alerts.eventChanged', reminder: 'alerts.eventReminder',
  missing: 'alerts.eventMissing', flapping: 'alerts.eventFlapping',
}
// Design system "DataTable": the event names the row; five columns by default, value and reason on request.
const COLUMNS: Column[] = [
  { id: 'time', label: t('alerts.colTime') },
  { id: 'event', label: t('alerts.colEvent'), required: true },
  { id: 'severity', label: t('alerts.colSeverity') },
  { id: 'rule', label: t('alerts.colRule') },
  { id: 'server', label: t('alerts.colServer') },
  { id: 'value', label: t('alerts.colValue') },
  { id: 'reason', label: t('alerts.colReason') },
]
const DEFAULTS = ['time', 'event', 'severity', 'rule', 'server']

export function History() {
  useTitle(t('pages.alertHistory'))
  const now = useNow()
  const [filter, setFilter] = useState<number | null>(null)
  const columns = useColumns('alertHistory', COLUMNS, DEFAULTS)
  const history = useAlertHistory(filter)
  const server = useServer().data ?? []
  const rules = useRules().data ?? []
  const entries: HistoryEntry[] = history.data?.pages.flatMap((p) => p.entries) ?? []

  return (
    <div className="flex flex-col gap-4">
      <Toolbar left={(
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('alerts.serverFilter')}</span>
          <select value={filter ?? ''} onChange={(e) => setFilter(e.target.value ? Number(e.target.value) : null)} className="field min-h-11 md:min-h-10">
            <option value="">{t('alerts.allServers')}</option>
            {server.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}><ColumnPicker all={COLUMNS} columns={columns} /></Toolbar>
      {history.isError && <Notice kind="error">{t('alerts.error')}</Notice>}
      {history.isPending && <Loading text={t('alerts.historyLoading')} />}
      {history.data && entries.length === 0 && <EmptyState text={t('alerts.historyEmpty')} />}
      {entries.length > 0 && (
        <Table single id="history-h" title={t('alerts.history')} header={COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label)}>
          {entries.map((e) => {
            const metric = rules.find((r) => r.id === e.rule_id)?.metric ?? ''
            const reason = [labelText(e.labels), e.reason].filter(Boolean).join(' · ')
            return (
              <tr key={e.id} className="border-t border-border">
                {columns.has('time') && <Cell num>{e.ts ? local(Date.parse(e.ts), now) : t('alerts.noSeverity')}</Cell>}
                <RowHeader>{EVENT[e.event] ? t(EVENT[e.event]!) : e.event}</RowHeader>
                {columns.has('severity') && (
                  <Cell>{e.severity ? <StatusBadge tone={e.severity === 'critical' ? 'crit' : 'warn'}>{t(e.severity === 'critical' ? 'alerts.critical' : 'alerts.warning')}</StatusBadge> : <span className="text-muted">{t('alerts.noSeverity')}</span>}</Cell>
                )}
                {columns.has('rule') && <Cell>{e.rule_name}</Cell>}
                {columns.has('server') && <Cell>{e.server_name}</Cell>}
                {columns.has('value') && <Cell num>{e.value == null ? t('alerts.noSeverity') : formatValue(metric, e.value)}</Cell>}
                {columns.has('reason') && <Cell>{reason}</Cell>}
              </tr>
            )
          })}
        </Table>
      )}
      {history.hasNextPage && (
        <div>
          <Button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? t('alerts.loadingOlder') : t('alerts.loadOlder')}
          </Button>
        </div>
      )}
    </div>
  )
}
