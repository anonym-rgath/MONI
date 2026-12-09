import { useQueries } from '@tanstack/react-query'
import { historyOptions } from '../../api/queries'
import type { Snapshot, TcpCounter, History } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue } from '../../strings/metrics'
import { EmptyState } from '../../ui/EmptyState'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { isNumber } from './Metrics'
import { seriesPoints, seriesRate, growth } from './historyData'

const WINDOW_MS = 10 * 60_000 // enough raw points for two intervals, but small
const nv = t('server.nv')
const per = (w: number | undefined) => (w === undefined ? nv : `${formatValue('moni_network_receive_bytes', w)}/s`)
const amount = (w: number | undefined) => (w === undefined ? nv : formatValue('moni_tcp_connections', w))

const seriesOf = (data: History | undefined, key: string, name: string | undefined) => {
  const series = data?.series.find((s) => s.labels[key] === name)
  return series ? seriesPoints(series.points) : undefined
}
// last rate from the two most recent points
const last = (data: History | undefined, key: string, name: string | undefined) => {
  const p = seriesOf(data, key, name)
  return p ? seriesRate(p).at(-1)?.avg : undefined
}
// increase in the window; if one side is missing entirely, the value stays unknown instead of 0
const sum = (a: number | undefined, b: number | undefined) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))

export function Network({ serverId, snapshot }: { serverId: number; snapshot: Snapshot | undefined }) {
  // one query per counter for all interfaces or containers
  const metrics = ['moni_network_receive_bytes', 'moni_network_transmit_bytes', 'moni_network_receive_packets', 'moni_network_transmit_packets', 'moni_network_receive_errors', 'moni_network_transmit_errors', 'moni_network_receive_drops', 'moni_network_transmit_drops', 'moni_container_network_receive_bytes', 'moni_container_network_transmit_bytes']
  const fetches = useQueries({ queries: metrics.map((m) => historyOptions(serverId, m, undefined, WINDOW_MS)) })
  const [rx, tx, rxP, txP, rxF, txF, rxV, txV, crx, ctx] = fetches.map((a) => a.data)
  const delta = (data: History | undefined, name: string | undefined) => { const p = seriesOf(data, 'interface', name); return p ? growth(p) : undefined }
  // virtual interfaces without any traffic (bond0, tunl0 …) would otherwise hide the real ones
  const list = (snapshot?.host?.network ?? []).filter((n) => !(isNumber(n.rx_bytes) && isNumber(n.tx_bytes) && n.rx_bytes + n.tx_bytes === 0))
  const packets = (name: string | undefined) => { const a = last(rxP, 'interface', name), b = last(txP, 'interface', name); return a === undefined || b === undefined ? undefined : a + b }

  const tcpRows: [string, string, TcpCounter][] = [
    ...(snapshot?.host?.tcp ? [['__host', t('server.tcpHost'), snapshot.host.tcp] as [string, string, TcpCounter]] : []),
    ...(snapshot?.containers ?? []).flatMap((c) => (c.status === 'running' && c.tcp && c.name ? [[`c:${c.name}`, c.name, c.tcp] as [string, string, TcpCounter]] : [])),
  ]
  // running containers from the snapshot plus all names with history
  const containerNames = [...new Set([...(snapshot?.containers ?? []).filter((c) => c.status === 'running').map((c) => c.name), ...(crx?.series ?? []).map((s) => s.labels.name), ...(ctx?.series ?? []).map((s) => s.labels.name)].filter((n): n is string => !!n))].sort()
  const hasTraffic = containerNames.some((n) => last(crx, 'name', n) !== undefined || last(ctx, 'name', n) !== undefined)

  return (
    <>
      {list.length === 0 ? <EmptyState text={t('server.noInterfaces')} /> : (
        <Table id="netzwerk-h" title={t('server.network')} header={[t('server.interface'), t('server.receivedPerS'), t('server.sentPerS'), t('server.packetsPerS'), t('server.errors10'), t('server.dropped10'), t('server.total')]}>
          {list.map((n, i) => (
            <tr key={`${n.interface}-${i}`} className="border-b border-border last:border-0">
              <RowHeader>{n.interface ?? nv}</RowHeader>
              <Cell num>{per(last(rx, 'interface', n.interface))}</Cell>
              <Cell num>{per(last(tx, 'interface', n.interface))}</Cell>
              <Cell num>{amount(packets(n.interface))}</Cell>
              <Cell num>{amount(sum(delta(rxF, n.interface), delta(txF, n.interface)))}</Cell>
              <Cell num>{amount(sum(delta(rxV, n.interface), delta(txV, n.interface)))}</Cell>
              <Cell num>{isNumber(n.rx_bytes) && isNumber(n.tx_bytes) ? formatValue('moni_network_receive_bytes', n.rx_bytes + n.tx_bytes) : nv}</Cell>
            </tr>
          ))}
        </Table>
      )}
      {tcpRows.length === 0 ? <EmptyState text={t('server.tcpEmpty')} /> : (
        <Table id="tcp-h" title={t('server.tcpTitle')} header={[t('server.tcpSource'), t('server.tcpEstablished'), t('server.tcpListening'), t('server.tcpTimeWait'), t('server.tcpCloseWait'), t('server.tcpOther')]}>
          {tcpRows.map(([key, name, z]) => (
            <tr key={key} className="border-b border-border last:border-0">
              <RowHeader>{name}</RowHeader>
              {[z.established, z.listen, z.time_wait, z.close_wait, z.other].map((w, i) => <Cell key={i} num>{amount(isNumber(w) ? w : undefined)}</Cell>)}
            </tr>
          ))}
        </Table>
      )}
      {!hasTraffic ? <EmptyState text={t('server.containerTrafficEmpty')} /> : (
        <Table id="container-verkehr-h" title={t('server.containerTraffic')} header={[t('server.containers'), t('server.receivedPerS'), t('server.sentPerS')]}>
          {containerNames.map((n) => (
            <tr key={n} className="border-b border-border last:border-0">
              <RowHeader>{n}</RowHeader>
              <Cell num>{per(last(crx, 'name', n))}</Cell>
              <Cell num>{per(last(ctx, 'name', n))}</Cell>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}
