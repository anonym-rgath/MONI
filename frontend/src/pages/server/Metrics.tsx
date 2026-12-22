import type { Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { FILL } from '../../ui/fill'
import { Icon, type IconName } from '../../ui/Icon'

export const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

// meter: value against its limits (thresholds of the default rules, migration 0004); without it the tile shows no bar.
interface Tile { label: string; icon: IconName; value: string | null; below?: string; meter?: { value: number; warn: number; crit: number; max: number } }
const PERCENT = { warn: 75, crit: 85, max: 100 }
const TEMPERATURE = { warn: 65, crit: 75, max: 100 }

function tiles(s: Snapshot | undefined): Tile[] {
  const h = s?.host
  const cpu = h?.cpu?.usage_percent
  const last = h?.load?.load1
  const m = h?.memory
  const ram = m?.usage_percent ?? (isNumber(m?.used_bytes) && isNumber(m?.total_bytes) && m.total_bytes > 0 ? (m.used_bytes / m.total_bytes) * 100 : undefined)
  const hottest = (h?.temperature?.zones ?? []).filter((z) => isNumber(z.celsius)).sort((a, b) => b.celsius! - a.celsius!)[0]
  const full = (h?.filesystems ?? []).filter((f) => isNumber(f.usage_percent)).sort((a, b) => b.usage_percent! - a.usage_percent!)[0]
  return [
    {
      label: t('server.cpu'), icon: 'cpu', meter: isNumber(cpu) ? { value: cpu, ...PERCENT } : undefined,
      value: isNumber(cpu) ? formatValue('moni_host_cpu_usage_percent', cpu) : null,
      below: isNumber(h?.cpu?.cores) && isNumber(last) ? t('server.cpuSub', { cores: h.cpu.cores, last: NUMBER.format(last) }) : undefined,
    },
    {
      label: t('server.ram'), icon: 'mem', meter: isNumber(ram) ? { value: ram, ...PERCENT } : undefined,
      value: isNumber(ram) ? formatValue('moni_host_memory_usage_percent', ram) : null,
      below: isNumber(m?.used_bytes) && isNumber(m?.total_bytes) ? t('server.ramSub', { used: formatValue('moni_host_memory_used_bytes', m.used_bytes), total: formatValue('moni_host_memory_total_bytes', m.total_bytes) }) : undefined,
    },
    { label: t('server.temperature'), icon: 'activity', meter: hottest ? { value: hottest.celsius!, ...TEMPERATURE } : undefined, value: hottest ? formatValue('moni_host_temperature_celsius', hottest.celsius) : null, below: hottest?.name ? t('server.temperatureSub', { zone: hottest.name }) : undefined },
    { label: t('server.storage'), icon: 'disk', meter: full ? { value: full.usage_percent!, ...PERCENT } : undefined, value: full ? formatValue('moni_filesystem_usage_percent', full.usage_percent) : null, below: full?.mountpoint },
    { label: t('server.uptime'), icon: 'clock', value: isNumber(h?.uptime_seconds) ? formatValue('moni_host_uptime_seconds', h.uptime_seconds) : null, below: h?.os?.name ?? undefined },
    ...updates(h?.updates),
  ]
}

// Only hosts that report anything get the tile (apt hosts, Windows with its restart flag; not Alpine or older agents).
function updates(u: NonNullable<Snapshot['host']>['updates']): Tile[] {
  if (!u || (u.pending == null && u.reboot_required == null)) return []
  const below = [
    isNumber(u.security) && u.security > 0 ? t('server.updatesSecurity', { count: u.security }) : null,
    u.reboot_required ? t('server.restartRequired') : null,
  ].filter(Boolean).join(' · ')
  return [{
    label: t('server.updates'), icon: 'arrowd',
    value: isNumber(u.pending) ? (u.pending === 0 ? t('server.upToDate') : NUMBER.format(u.pending)) : null,
    below: below || undefined,
  }]
}

const tier = (m: NonNullable<Tile['meter']>) => (m.value >= m.crit ? 'crit' : m.value >= m.warn ? 'warn' : 'ok')

// Missing values read "not available" (never 0 or empty). The bar is decoration; the number stays text.
export function Metrics({ snapshot }: { snapshot: Snapshot | undefined }) {
  return (
    <dl className="shell m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))] gap-1">
      {tiles(snapshot).map((k) => (
        <div key={k.label} className="raised flex flex-col gap-2 px-4 pt-3.5 pb-4">
          <dt className="flex items-center gap-2 text-meta font-medium text-text-2">
            <span aria-hidden="true" className="grid size-7 place-items-center rounded-lg bg-surface-2 text-text"><Icon name={k.icon} size={15} /></span>
            {k.label}
          </dt>
          <dd className={`m-0 text-[1.625rem] leading-tight font-semibold tracking-tight ${k.value ? 'num' : 'text-muted'}`}>
            {k.value ?? t('server.nv')}
          </dd>
          {k.meter && (
            <dd aria-hidden="true" className="m-0 h-2 overflow-hidden rounded-full bg-track">
              <span className={`block h-full rounded-full ${FILL[tier(k.meter)]}`} style={{ width: `${Math.min(100, Math.max(0, (k.meter.value / k.meter.max) * 100))}%` }} />
            </dd>
          )}
          {k.below && <dd className="m-0 truncate text-meta text-muted" title={k.below}>{k.below}</dd>}
        </div>
      ))}
    </dl>
  )
}
