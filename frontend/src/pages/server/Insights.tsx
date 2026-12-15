import { useAvailability, useForecast } from '../../api/queries'
import type { DiskForecast } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { FILL } from '../../ui/fill'
import { Notice } from '../../ui/Notice'
import { availabilityTone, byUrgency, dailyAvailability } from './insightData'

const PERCENT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const pct = (v: number) => `${PERCENT.format(v)} %`
const DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
const TEXT = { ok: 'text-ok-text', warn: 'text-warn-text', crit: 'text-crit-text' } as const

// Design system "TickBars": one bar per local day, height and color by share. The bars are decoration;
// the summary and every day's title carry the numbers.
export function AvailabilityCard({ serverId }: { serverId: number }) {
  const q = useAvailability(serverId)
  const data = q.data ? dailyAvailability(q.data) : null
  const low = data?.days.filter((d) => d.percent != null && d.percent < 99).length ?? 0
  return (
    <section aria-labelledby="avail-h" className="flex min-w-0 flex-[2_1_480px] flex-col gap-4 card p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div>
          <h2 id="avail-h" className="m-0 text-title font-semibold tracking-tight">{t('server.availabilityTitle')}</h2>
          <p className="m-0 text-meta text-muted">{t('server.availabilitySub')}</p>
        </div>
        {data?.total != null && (
          <p className="m-0 text-right">
            <span className={`num block text-[1.625rem] leading-tight font-semibold tracking-tight ${TEXT[availabilityTone(data.total)]}`}>{pct(data.total)}</span>
            <span className="text-meta text-muted">{low > 0 ? t('server.availabilityLow', { n: low }) : t('server.availabilityAllGood')}</span>
          </p>
        )}
      </div>
      {q.isError && <Notice kind="error">{t('server.noHistoryData')}</Notice>}
      {data && data.total == null && <p className="m-0 text-sm text-muted">{t('server.availabilityEmpty')}</p>}
      {data && data.total != null && (
        <div role="img" aria-label={t('server.availabilityLabel', { value: pct(data.total), low })} className="flex h-16 items-end gap-[3px]">
          {data.days.map((d) => {
            const date = DAY.format(d.start)
            const title = d.percent == null ? t('server.availabilityNotYet', { date }) : t('server.availabilityDay', { date, value: pct(d.percent) })
            const height = d.percent == null ? 12 : Math.max(12, d.percent)
            return (
              <span key={d.start} title={title} className="flex h-full flex-1 items-end">
                <span className={`block w-full rounded-full ${d.percent == null ? 'bg-track' : FILL[availabilityTone(d.percent)]}`} style={{ height: `${height}%` }} />
              </span>
            )
          })}
        </div>
      )}
      {data && data.total != null && (
        <div aria-hidden="true" className="flex justify-between text-meta text-muted">
          <span>{DAY.format(data.days[0]!.start)}</span><span>{DAY.format(data.days.at(-1)!.start)}</span>
        </div>
      )}
    </section>
  )
}

// Text for one file system: when it is expected to be full, or why there is no date.
export function forecastText(f: DiskForecast): string {
  if (!f.enough_data) return t('server.forecastLearning')
  if (f.days_until_full == null) return t('server.forecastNotGrowing')
  if (f.days_until_full > 365) return t('server.forecastFar')
  if (f.days_until_full < 1) return t('server.forecastFullSoon')
  const days = Math.round(f.days_until_full)
  const when = f.full_at ? ` ${t('server.forecastOn', { date: DAY.format(Date.parse(f.full_at)) })}` : ''
  return (days === 1 ? t('server.forecastFullOne') : t('server.forecastFull', { days })) + when
}

// Tone by days left: under 14 days critical, under 60 days a warning.
export const forecastTone = (f: DiskForecast) =>
  f.days_until_full == null || f.days_until_full > 365 ? null : f.days_until_full < 14 ? 'crit' : f.days_until_full < 60 ? 'warn' : null

export function ForecastCard({ serverId }: { serverId: number }) {
  const q = useForecast(serverId)
  const list = q.data ? byUrgency(q.data.filesystems).slice(0, 4) : []
  if (q.data && q.data.filesystems.length === 0) return null
  return (
    <section aria-labelledby="forecast-h" className="flex min-w-0 flex-[1_1_300px] flex-col gap-3 card p-5">
      <div>
        <h2 id="forecast-h" className="m-0 text-title font-semibold tracking-tight">{t('server.forecastTitle')}</h2>
        {q.data && <p className="m-0 text-meta text-muted">{t('server.forecastSub', { days: q.data.days })}</p>}
      </div>
      {q.isError && <Notice kind="error">{t('server.noHistoryData')}</Notice>}
      <ul className="m-0 flex list-none flex-col p-0">
        {list.map((f) => {
          const tone = forecastTone(f)
          return (
            <li key={JSON.stringify(f.labels)} className="flex flex-col gap-1 border-t border-border py-2.5 first:border-t-0 first:pt-0">
              <div className="flex items-baseline justify-between gap-3">
                <span className="code truncate text-meta" title={f.mountpoint ?? ''}>{f.mountpoint}</span>
                <span className="num text-meta text-muted">{pct(f.percent)}</span>
              </div>
              <span className={`text-sm font-medium ${tone ? TEXT[tone] : ''}`}>{forecastText(f)}</span>
              {f.growth_bytes_per_day != null && f.growth_bytes_per_day > 0 && (
                <span className="text-meta text-muted">{t('server.forecastGrowth', { value: formatValue('moni_filesystem_used_bytes', f.growth_bytes_per_day) })}</span>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
