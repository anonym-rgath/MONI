import type { Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'

export const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

interface Tile { label: string; value: string | null; below?: string }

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
      label: t('server.cpu'),
      value: isNumber(cpu) ? formatValue('moni_host_cpu_usage_percent', cpu) : null,
      below: isNumber(h?.cpu?.cores) && isNumber(last) ? t('server.cpuSub', { cores: h.cpu.cores, last: NUMBER.format(last) }) : undefined,
    },
    {
      label: t('server.ram'),
      value: isNumber(ram) ? formatValue('moni_host_memory_usage_percent', ram) : null,
      below: isNumber(m?.used_bytes) && isNumber(m?.total_bytes) ? t('server.ramSub', { used: formatValue('moni_host_memory_used_bytes', m.used_bytes), total: formatValue('moni_host_memory_total_bytes', m.total_bytes) }) : undefined,
    },
    { label: t('server.temperature'), value: hottest ? formatValue('moni_host_temperature_celsius', hottest.celsius) : null, below: hottest?.name ? t('server.temperatureSub', { zone: hottest.name }) : undefined },
    { label: t('server.storage'), value: full ? formatValue('moni_filesystem_usage_percent', full.usage_percent) : null, below: full?.mountpoint },
    { label: t('server.uptime'), value: isNumber(h?.uptime_seconds) ? formatValue('moni_host_uptime_seconds', h.uptime_seconds) : null },
  ]
}

// Missing values read "not available" (never 0 or empty).
export function Metrics({ snapshot }: { snapshot: Snapshot | undefined }) {
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))] gap-3">
      {tiles(snapshot).map((k) => (
        <div key={k.label} className="flex flex-col gap-0.5 card px-4 py-3.5">
          <dt className="text-[0.8125rem] text-muted">{k.label}</dt>
          <dd className={`m-0 text-[1.375rem] font-medium ${k.value ? 'num' : 'text-muted'}`}>
            {k.value ?? t('server.nv')}
            {k.below && <span className="block truncate font-sans text-[0.8125rem] font-normal text-muted" title={k.below}>{k.below}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}
