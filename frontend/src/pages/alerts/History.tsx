import { useState } from 'react'
import { useAlertHistory, useRules, useServer } from '../../api/queries'
import type { HistoryEntry } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { formatValue, labelText } from '../../strings/metrics'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { useTitle } from '../../ui/useTitle'
import { local, useNow } from '../../ui/Time'
import { Selection } from './fields'

export const EVENT: Record<string, StringKey> = {
  firing: 'alerts.eventFiring', resolved: 'alerts.eventResolved', changed: 'alerts.eventChanged', reminder: 'alerts.eventReminder',
}
const HEADER: StringKey[] = ['alerts.colTime', 'alerts.colEvent', 'alerts.colSeverity', 'alerts.colRule', 'alerts.colServer', 'alerts.colValue', 'alerts.colReason']

export function History() {
  useTitle(t('pages.alertHistory'))
  const now = useNow()
  const [filter, setFilter] = useState<number | null>(null)
  const history = useAlertHistory(filter)
  const server = useServer().data ?? []
  const rules = useRules().data ?? []
  const entries: HistoryEntry[] = history.data?.pages.flatMap((p) => p.entries) ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="max-w-72">
        <Selection label={t('alerts.serverFilter')} value={filter ?? ''} onChange={(e) => setFilter(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t('alerts.allServers')}</option>
          {server.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Selection>
      </div>
      {history.isError && <Notice kind="error">{t('alerts.error')}</Notice>}
      {history.isPending && <Loading text={t('alerts.historyLoading')} />}
      {history.data && entries.length === 0 && <EmptyState text={t('alerts.historyEmpty')} />}
      {entries.length > 0 && (
        <Table id="verlauf-h" title={t('alerts.history')} header={HEADER.map((k) => t(k))}>
          {entries.map((e) => {
            const metric = rules.find((r) => r.id === e.rule_id)?.metric ?? ''
            const reason = [labelText(e.labels), e.reason].filter(Boolean).join(' · ')
            return (
              <tr key={e.id} className="border-t border-border">
                <Cell num>{e.ts ? local(Date.parse(e.ts), now) : t('alerts.noSeverity')}</Cell>
                <RowHeader>{EVENT[e.event] ? t(EVENT[e.event]!) : e.event}</RowHeader>
                <td className={`px-4 py-2.5 font-medium ${e.severity === 'critical' ? 'text-crit-text' : e.severity === 'warning' ? 'text-warn-text' : 'text-muted'}`}>
                  {e.severity ? t(e.severity === 'critical' ? 'alerts.critical' : 'alerts.warning') : t('alerts.noSeverity')}
                </td>
                <Cell>{e.rule_name}</Cell>
                <Cell>{e.server_name}</Cell>
                <Cell num>{e.value == null ? t('alerts.noSeverity') : formatValue(metric, e.value)}</Cell>
                <Cell>{reason}</Cell>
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
