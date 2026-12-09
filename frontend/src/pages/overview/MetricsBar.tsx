import { LIVE_MS } from '../../api/queries'
import type { Alert, Server } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { secondsSince, ago } from '../../ui/Time'
import { brauchtAufmerksamkeit } from './urgency'

function Stat({ label, value, below }: { label: string; value: string; below: string }) {
  return (
    <div className="flex flex-col gap-1 card px-5 py-4">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="num m-0 text-[28px] leading-tight font-medium">{value}</dd>
      <dd className="m-0 text-[13px] text-muted">{below}</dd>
    </div>
  )
}

// updated: time of the last server list fetch (ms), 0 as long as none has happened.
export function MetricsBar({ server, alerts, now, updated }: { server: Server[]; alerts: Alert[]; now: number; updated: number }) {
  const problems = server.filter((s) => brauchtAufmerksamkeit(s, alerts)).length
  const isOpen = alerts.filter((a) => a.state === 'firing')
  const critical = isOpen.filter((a) => a.severity === 'critical').length
  const withData = server.filter((s) => s.summary?.containers_running != null && s.summary.containers_total != null)
  const run = withData.reduce((n, s) => n + s.summary!.containers_running!, 0)
  const total = withData.reduce((n, s) => n + s.summary!.containers_total!, 0)
  const net = server.flatMap((s) => s.summary?.network_bytes_per_second ?? [])
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4" aria-label={t('overview.metrics')}>
      <Stat label={t('overview.statServers')} value={String(server.length)}
        below={problems === 0 ? t('overview.allReachable') : t(problems === 1 ? 'overview.needsAttention' : 'overview.needAttention', { n: problems })} />
      <Stat label={t('overview.statAlerts')} value={String(isOpen.length)}
        below={critical > 0 ? t('overview.alertsCritical', { n: critical }) : t('overview.alertsQuiet')} />
      <Stat label={t('overview.statContainers')} value={withData.length > 0 ? `${run}/${total}` : t('card.noData')} below={t('overview.containersRunning')} />
      <Stat label={t('overview.statNetwork')} value={net.length > 0 ? `${formatValue('moni_network_receive_bytes', net.reduce((a, b) => a + b, 0))}/s` : t('card.noData')} below={t('overview.statNetworkSub')} />
      <Stat label={t('overview.statUpdated')} value={updated > 0 ? ago(secondsSince(updated, now)) : t('card.noData')} below={t('overview.statUpdatedSub', { n: LIVE_MS / 1000 })} />
    </dl>
  )
}
