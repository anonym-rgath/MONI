import { useForecast } from '../../api/queries'
import type { DiskForecast, Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { byteRate, formatValue } from '../../strings/metrics'
import { EmptyState } from '../../ui/EmptyState'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { forecastText, forecastTone } from './Insights'
import { isNumber } from './Metrics'

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const nv = t('server.nv')

// The bar is only decoration, the number (with a word for warning or critical) carries the message (D11).
function Usage({ percent }: { percent: number | null | undefined }) {
  if (!isNumber(percent)) return <span className="text-muted">{nv}</span>
  const tier = percent >= 85 ? 'crit' : percent >= 75 ? 'warn' : 'ok'
  const word = tier === 'crit' ? ` ${t('card.wordCritical')}` : tier === 'warn' ? ` ${t('card.wordWarning')}` : ''
  return (
    <span className="flex items-center gap-2.5">
      <span aria-hidden="true" className="h-2 w-24 overflow-hidden rounded-full bg-track">
        <span className={`block h-full ${{ ok: 'bg-ok', warn: 'bg-warn', crit: 'bg-crit' }[tier]}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </span>
      <span className={{ ok: '', warn: 'text-warn-text', crit: 'text-crit-text' }[tier]}>{`${NUMBER.format(percent)} %${word}`}</span>
    </span>
  )
}

function Prognosis({ f }: { f: DiskForecast | undefined }) {
  if (!f) return <span className="text-muted">{nv}</span>
  const tone = forecastTone(f)
  return <span className={`whitespace-nowrap ${tone === 'crit' ? 'text-crit-text' : tone === 'warn' ? 'text-warn-text' : f.enough_data ? '' : 'text-muted'}`}>{forecastText(f)}</span>
}

export function Disks({ snapshot }: { snapshot: Snapshot | undefined }) {
  const list = snapshot?.host?.disks ?? []
  if (list.length === 0) return null // older agents or no readable counters
  const rate = (v: number | null | undefined) => (isNumber(v) ? byteRate(v) : nv)
  return (
    <Table id="disks-h" title={t('server.disks')} header={[t('server.disk'), t('server.readPerS'), t('server.writtenPerS'), t('server.busy')]}>
      {list.map((d, i) => (
        <tr key={`${d.device}-${i}`} className="border-b border-border last:border-0">
          <RowHeader>{d.device ?? nv}</RowHeader>
          <Cell num>{rate(d.read_bytes_per_second)}</Cell>
          <Cell num>{rate(d.write_bytes_per_second)}</Cell>
          <Cell num>{isNumber(d.busy_percent) ? `${NUMBER.format(d.busy_percent)} %` : nv}</Cell>
        </tr>
      ))}
    </Table>
  )
}

export function FileSystems({ serverId, snapshot }: { serverId: number; snapshot: Snapshot | undefined }) {
  const list = snapshot?.host?.filesystems ?? []
  const forecast = useForecast(serverId).data?.filesystems ?? []
  if (list.length === 0) return <EmptyState text={t('server.noFileSystems')} />
  return (
    <Table id="file-systems-h" title={t('server.fileSystems')} header={[t('server.mountPoint'), t('server.device'), t('server.type'), t('server.usedOfTotal'), t('server.usage'), t('server.inodes'), t('server.forecastCol')]}>
      {list.map((f, i) => (
        <tr key={`${f.mountpoint}-${i}`} className="border-b border-border last:border-0">
          <RowHeader wrap>{f.mountpoint ?? nv}</RowHeader>
          <Cell><span className="break-all">{f.device ?? nv}</span></Cell>
          <Cell>{f.fstype ?? nv}</Cell>
          <Cell num>{isNumber(f.used_bytes) && isNumber(f.total_bytes) ? t('server.usedOf', { used: formatValue('moni_filesystem_used_bytes', f.used_bytes), total: formatValue('moni_filesystem_size_bytes', f.total_bytes) }) : nv}</Cell>
          <Cell num><Usage percent={f.usage_percent} /></Cell>
          <Cell num>{isNumber(f.inodes_usage_percent) ? <Usage percent={f.inodes_usage_percent} /> : <span className="text-muted">{nv}</span>}</Cell>
          <Cell><Prognosis f={forecast.find((p) => p.mountpoint === f.mountpoint && (p.labels.device ?? null) === (f.device ?? null))} /></Cell>
        </tr>
      ))}
    </Table>
  )
}
