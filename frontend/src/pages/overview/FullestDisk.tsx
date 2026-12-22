import type { Server } from '../../api/types'
import { t } from '../../strings/en'
import { Gauge } from '../../ui/Gauge'

const BOUNDS = { warn: 75, crit: 85 } // thresholds of the default storage rule (migration 0004)
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

// Dark card with a tick gauge for the fullest file system across all servers; nothing without data.
export function FullestDisk({ server }: { server: Server[] }) {
  const fullest = server
    .flatMap((s) => (s.summary?.filesystem_max && Number.isFinite(s.summary.filesystem_max.percent) ? [{ server: s, fs: s.summary.filesystem_max }] : []))
    .sort((a, b) => b.fs.percent - a.fs.percent)[0]
  if (!fullest) return null
  const value = `${NUMBER.format(fullest.fs.percent)} %`
  const tier = fullest.fs.percent >= BOUNDS.crit ? t('card.wordCritical') : fullest.fs.percent >= BOUNDS.warn ? t('card.wordWarning') : ''
  return (
    <section aria-labelledby="fullest-h" className="flex flex-[1_1_300px] flex-col gap-2 rounded-[20px] bg-feature p-5 text-on-feature shadow-[0_0_0_1px_var(--card-border)]">
      <h2 id="fullest-h" className="m-0 text-title font-semibold tracking-tight">{t('overview.fullestTitle')}</h2>
      <p className="code m-0 text-meta wrap-anywhere text-muted-feature">{t('overview.fullestWhere', { server: fullest.server.name, mountpoint: fullest.fs.mountpoint })}</p>
      <div className="relative mx-auto my-auto w-full max-w-72 py-2">
        <Gauge value={fullest.fs.percent} warn={BOUNDS.warn} crit={BOUNDS.crit} />
        <p className="absolute inset-x-0 bottom-1 m-0 text-center">
          <span className="num block text-[2.25rem] leading-none font-semibold tracking-tight">{value}</span>
          {tier && <span className="text-meta font-medium">{tier.trim()}</span>}
        </p>
      </div>
      <p className="m-0 mt-auto text-meta text-muted-feature">{t('overview.fullestLimit', { warn: `${BOUNDS.warn} %`, crit: `${BOUNDS.crit} %` })}</p>
    </section>
  )
}
