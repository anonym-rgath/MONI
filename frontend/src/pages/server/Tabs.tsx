import { Link, useOutletContext } from 'react-router'
import { useAlerts, useAlertHistory, useRules } from '../../api/queries'
import type { Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue, labelText } from '../../strings/metrics'
import { Notice } from '../../ui/Notice'
import { Loading } from '../../ui/Loading'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { duration, local, secondsSince, useNow } from '../../ui/Time'
import { openAlerts } from '../overview/urgency'
import { EVENT } from '../alerts/History'
import { Container } from './Container'
import { Disks, FileSystems } from './FileSystems'
import { Services } from './Services'
import { Logs } from './Logs'
import { AvailabilityCard, ForecastCard } from './Insights'
import { Metrics } from './Metrics'
import { Network } from './Network'
import { History } from './History'
import type { SectionId } from './historyData'

// ready: the snapshot arrived or there is none yet (404); until then the tabs claim nothing about the server.
export interface ServerContext { id: number; snapshot: Snapshot | undefined; ready: boolean; range: SectionId; rangeMs: number }
export const useServerContext = () => useOutletContext<ServerContext>()

export function Summary() {
  const k = useServerContext()
  return (
    <>
      {k.ready && <Metrics snapshot={k.snapshot} />}
      <div className="flex flex-wrap gap-4">
        <AvailabilityCard serverId={k.id} />
        <ForecastCard serverId={k.id} />
      </div>
      <History serverId={k.id} snapshot={k.snapshot} range={k.range} />
      {k.ready && <Container serverId={k.id} snapshot={k.snapshot} rangeMs={k.rangeMs} preview={5} />}
    </>
  )
}

export function ContainersTab() {
  const k = useServerContext()
  if (!k.ready) return null
  // in the summary the history heading already names the time range
  return <Container serverId={k.id} snapshot={k.snapshot} rangeMs={k.rangeMs} range={t('server.history', { range: t(`server.last${k.range}`) })} />
}

export function FileSystemsTab() {
  const k = useServerContext()
  if (!k.ready) return null
  return (
    <>
      <FileSystems serverId={k.id} snapshot={k.snapshot} />
      <Disks snapshot={k.snapshot} />
    </>
  )
}

export function ServicesTab() {
  const k = useServerContext()
  if (!k.ready) return null
  return <Services snapshot={k.snapshot} />
}

export function LogsTab() {
  const k = useServerContext()
  return <Logs serverId={k.id} snapshot={k.snapshot} />
}

export function NetworkTab() {
  const k = useServerContext()
  if (!k.ready) return null
  return (
    <>
      <History networkOnly serverId={k.id} snapshot={k.snapshot} range={k.range} />
      <Network serverId={k.id} snapshot={k.snapshot} />
    </>
  )
}

const TONE = { critical: 'crit', warning: 'warn' } as const

export function AlertsTab() {
  const { id } = useServerContext()
  const now = useNow()
  const alerts = useAlerts()
  const rules = useRules().data ?? []
  const history = useAlertHistory(id)
  const isOpen = openAlerts(id, alerts.data ?? [])
  const entries = history.data?.pages.flatMap((p) => p.entries) ?? []
  const metricInfo = (ruleId: number) => rules.find((r) => r.id === ruleId)?.metric ?? ''
  const severity = (s: 'critical' | 'warning' | null) => (s ? t(s === 'critical' ? 'alerts.critical' : 'alerts.warning') : t('alerts.noSeverity'))
  return (
    <>
      {(alerts.isError || history.isError) && <Notice kind="error">{t('alerts.error')}</Notice>}
      {alerts.isPending && <Loading text={t('alerts.loading')} />}
      {alerts.data && (isOpen.length === 0 ? <EmptyState text={t('alerts.none')} /> : (
        <Table id="server-offen-h" title={isOpen.length === 1 ? t('alerts.openOne') : t('alerts.openMany', { n: isOpen.length })}
          header={[t('alerts.colSeverity'), t('alerts.colRule'), t('alerts.colValue'), t('alerts.colDetails')]}>
          {isOpen.map((a) => (
            <tr key={`${a.rule.id}-${JSON.stringify(a.labels)}`} className="border-b border-border last:border-0">
              <Cell><StatusBadge tone={TONE[a.severity]}>{severity(a.severity)}</StatusBadge></Cell>
              <RowHeader>{a.rule.name}</RowHeader>
              <Cell num>{formatValue(metricInfo(a.rule.id), a.value)}</Cell>
              <Cell>{[labelText(a.labels), a.since ? t('overview.since', { duration: duration(secondsSince(Date.parse(a.since), now)) }) : ''].filter(Boolean).join(' · ')}</Cell>
            </tr>
          ))}
        </Table>
      ))}
      {history.isPending && <Loading text={t('alerts.historyLoading')} />}
      {history.data && (entries.length === 0 ? <EmptyState text={t('alerts.historyEmpty')} /> : (
        <Table id="server-history-h" title={t('alerts.history')} header={[t('alerts.colTime'), t('alerts.colEvent'), t('alerts.colSeverity'), t('alerts.colRule'), t('alerts.colValue'), t('alerts.colReason')]}>
          {entries.map((e) => (
            <tr key={e.id} className="border-b border-border last:border-0">
              <Cell num>{e.ts ? local(Date.parse(e.ts), now) : t('alerts.noSeverity')}</Cell>
              <RowHeader>{EVENT[e.event] ? t(EVENT[e.event]!) : e.event}</RowHeader>
              <Cell>{e.severity ? <StatusBadge tone={TONE[e.severity]}>{severity(e.severity)}</StatusBadge> : <span className="text-muted">{severity(null)}</span>}</Cell>
              <Cell>{e.rule_name}</Cell>
              <Cell num>{e.value == null ? t('alerts.noSeverity') : formatValue(metricInfo(e.rule_id), e.value)}</Cell>
              <Cell>{[labelText(e.labels), e.reason].filter(Boolean).join(' · ')}</Cell>
            </tr>
          ))}
        </Table>
      ))}
      {history.hasNextPage && (
        <div>
          <Button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? t('alerts.loadingOlder') : t('alerts.loadOlder')}
          </Button>
        </div>
      )}
      <p className="m-0"><Link to="/alerts" className="text-accent underline underline-offset-3">{t('server.allAlerts')}</Link></p>
    </>
  )
}
