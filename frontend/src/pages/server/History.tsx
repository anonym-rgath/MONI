import { memo } from 'react'
import type { Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { Chart } from './Chart'
import { isNumber } from './Metrics'
import { SECTIONS, type SectionId } from './historyData'

// The primary interface is the one with the most received bytes; lo does not count.
export function primaryInterface(s: Snapshot | undefined): string | null {
  const net = (s?.host?.network ?? []).filter((n) => n.interface && n.interface !== 'lo' && isNumber(n.rx_bytes))
  return net.sort((a, b) => b.rx_bytes! - a.rx_bytes!)[0]?.interface ?? null
}

const per = (metric: string) => (w: number) => `${formatValue(metric, w)}/s`
// Error rates at the alert thresholds are below 1/s and would show as 0/s: show them per minute.
const perMinute = (w: number) => `${formatValue('moni_network_receive_errors', w * 60)}/min`
const fmt = (metric: string) => (w: number) => formatValue(metric, w)

// memo: the page's one-second tick (age labels) should not redraw the charts; the props are stable.
// networkOnly: the Network tab shows only the network chart above the table, the time range switch sits in the header row.
export const History = memo(function History({ serverId, snapshot, range, networkOnly = false }: { serverId: number; snapshot: Snapshot | undefined; range: SectionId; networkOnly?: boolean }) {
  const ms = SECTIONS.find((b) => b.id === range)!.ms
  const net = primaryInterface(snapshot)
  const netChart = net ? (
    <Chart serverId={serverId} rangeMs={ms} title={t('server.chartNetwork', { name: net })} series={[
      { metric: 'moni_network_receive_bytes', label: `interface:${net}`, name: t('server.received'), counter: true, format: per('moni_network_receive_bytes') },
      { metric: 'moni_network_transmit_bytes', label: `interface:${net}`, name: t('server.sent'), counter: true, format: per('moni_network_transmit_bytes') },
    ]} />
  ) : (
    <figure className="m-0 flex flex-col gap-3 card p-4">
      <figcaption className="flex flex-col gap-1"><h3 className="m-0 text-sm font-medium text-muted">{t('server.network')}</h3><p className="m-0 text-sm text-muted">{t('server.noHistoryData')}</p></figcaption>
    </figure>
  )
  return (
    <section aria-labelledby="verlauf-h" className="flex flex-col gap-3">
      <h2 id="verlauf-h" className="m-0 text-title font-semibold tracking-tight">{t('server.history', { range: t(`server.last${range}`) })}</h2>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-4">
        {networkOnly ? (
          <>
            {netChart}
            {net && (
              <Chart optional serverId={serverId} rangeMs={ms} title={t('server.chartNetworkErrors', { name: net })} series={[
                { metric: 'moni_network_receive_errors', label: `interface:${net}`, name: t('server.rxErrors'), counter: true, format: perMinute },
                { metric: 'moni_network_transmit_errors', label: `interface:${net}`, name: t('server.txErrors'), counter: true, format: perMinute },
                { metric: 'moni_network_receive_drops', label: `interface:${net}`, name: t('server.rxDropped'), counter: true, format: perMinute },
                { metric: 'moni_network_transmit_drops', label: `interface:${net}`, name: t('server.txDropped'), counter: true, format: perMinute },
              ]} />
            )}
          </>
        ) : (
          <>
            <div className="col-span-full">
              <Chart serverId={serverId} rangeMs={ms} title={t('server.chartCpu')} series={[{ metric: 'moni_host_cpu_usage_percent', name: t('server.cpu'), format: fmt('moni_host_cpu_usage_percent') }]} />
            </div>
            <Chart serverId={serverId} rangeMs={ms} title={t('server.chartRam')} series={[{ metric: 'moni_host_memory_usage_percent', name: t('server.ram'), format: fmt('moni_host_memory_usage_percent') }]} />
            {netChart}
            <Chart optional serverId={serverId} rangeMs={ms} title={t('server.chartTemperature')} series={[{ metric: 'moni_host_temperature_celsius', name: t('server.temperature'), format: fmt('moni_host_temperature_celsius') }]} />
          </>
        )}
      </div>
    </section>
  )
})
