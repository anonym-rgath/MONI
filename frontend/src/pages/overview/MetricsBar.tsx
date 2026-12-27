import type { Alert, Server } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { Icon, type IconName } from '../../ui/Icon'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { brauchtAufmerksamkeit } from './urgency'

// Design system "metric card": raised body inside a sunken shell; the footer explains the number.
function Stat({ icon, label, value, below, badge }: { icon: IconName; label: string; value: string; below: string; badge?: { tone: Tone; text: string } }) {
  return (
    <li data-stat className="shell flex flex-col">
      <div className="raised flex flex-col gap-3 px-4 pt-3.5 pb-4">
        <div className="flex items-center justify-between gap-2">
          <p className="m-0 flex items-center gap-2 text-meta font-medium text-text-2">
            <span aria-hidden="true" className="grid size-7 place-items-center rounded-lg bg-surface-2 text-text"><Icon name={icon} size={15} /></span>
            <span data-stat-label>{label}</span>
          </p>
          {badge && <StatusBadge tone={badge.tone}>{badge.text}</StatusBadge>}
        </div>
        <p className="num m-0 text-[2rem] leading-none font-semibold tracking-tight">{value}</p>
      </div>
      <p className="m-0 px-3 pt-2 pb-1.5 text-meta text-muted">{below}</p>
    </li>
  )
}

export function MetricsBar({ server, alerts }: { server: Server[]; alerts: Alert[] }) {
  const problems = server.filter((s) => brauchtAufmerksamkeit(s, alerts)).length
  const isOpen = alerts.filter((a) => a.state === 'firing')
  const critical = isOpen.filter((a) => a.severity === 'critical').length
  const withData = server.filter((s) => s.summary?.containers_running != null && s.summary.containers_total != null)
  const run = withData.reduce((n, s) => n + s.summary!.containers_running!, 0)
  const total = withData.reduce((n, s) => n + s.summary!.containers_total!, 0)
  const net = server.flatMap((s) => s.summary?.network_bytes_per_second ?? [])
  return (
    <ul className="m-0 grid list-none p-0 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-4" aria-label={t('overview.metrics')}>
      <Stat icon="server" label={t('overview.statServers')}
        badge={problems === 0 ? { tone: 'ok', text: t('overview.badgeOk') } : { tone: 'warn', text: String(problems) }} value={String(server.length)}
        below={problems === 0 ? t('overview.allReachable') : t(problems === 1 ? 'overview.needsAttention' : 'overview.needAttention', { n: problems })} />
      <Stat icon="bell" label={t('overview.statAlerts')}
        badge={critical > 0 ? { tone: 'crit', text: t('overview.severityCritical') } : undefined} value={String(isOpen.length)}
        below={critical > 0 ? t('overview.alertsCritical', { n: critical }) : t(isOpen.length > 0 ? 'overview.alertsNoneCritical' : 'overview.alertsQuiet')} />
      <Stat icon="box" label={t('overview.statContainers')} value={withData.length > 0 ? `${run}/${total}` : t('card.noData')} below={t('overview.containersRunning')} />
      <Stat icon="activity" label={t('overview.statNetwork')} badge={net.length > 0 ? { tone: 'neutral', text: t('overview.badgeLive') } : undefined} value={net.length > 0 ? `${formatValue('moni_network_receive_bytes', net.reduce((a, b) => a + b, 0))}/s` : t('card.noData')} below={t('overview.statNetworkSub')} />
    </ul>
  )
}
