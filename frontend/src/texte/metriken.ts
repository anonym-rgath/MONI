import { dauer } from '../ui/Zeit'

// Plain names for the manager's metrics (backend/moni/metrics_model.py HELP plus moni_server_up); shared by alerts and history.
export type Einheit = 'prozent' | 'celsius' | 'bytes' | 'bytes_je_s' | 'anzahl' | 'dauer' | 'zustand'
interface Metrik { name: string; einheit: Einheit; schlecht?: string; gut?: string } // schlecht/gut: state word for value 0 and 1

export const METRIKEN: Record<string, Metrik> = {
  moni_server_up: { name: 'Server', einheit: 'zustand', schlecht: 'unreachable', gut: 'reachable' },
  moni_host_cpu_usage_percent: { name: 'CPU usage', einheit: 'prozent' },
  moni_host_load1: { name: 'Load (1 minute)', einheit: 'anzahl' },
  moni_host_load5: { name: 'Load (5 minutes)', einheit: 'anzahl' },
  moni_host_load15: { name: 'Load (15 minutes)', einheit: 'anzahl' },
  moni_host_memory_total_bytes: { name: 'Total memory', einheit: 'bytes' },
  moni_host_memory_used_bytes: { name: 'Used memory', einheit: 'bytes' },
  moni_host_memory_usage_percent: { name: 'Memory usage', einheit: 'prozent' },
  moni_host_swap_used_bytes: { name: 'Used swap', einheit: 'bytes' },
  moni_host_uptime_seconds: { name: 'Uptime', einheit: 'dauer' },
  moni_host_processes: { name: 'Processes', einheit: 'anzahl' },
  moni_host_temperature_celsius: { name: 'Temperature', einheit: 'celsius' },
  moni_filesystem_size_bytes: { name: 'File system size', einheit: 'bytes' },
  moni_filesystem_used_bytes: { name: 'File system used', einheit: 'bytes' },
  moni_filesystem_usage_percent: { name: 'File system usage', einheit: 'prozent' },
  moni_network_receive_bytes: { name: 'Network received', einheit: 'bytes' },
  moni_network_transmit_bytes: { name: 'Network sent', einheit: 'bytes' },
  moni_network_receive_packets: { name: 'Packets received', einheit: 'anzahl' },
  moni_network_transmit_packets: { name: 'Packets sent', einheit: 'anzahl' },
  moni_network_receive_errors: { name: 'Network receive errors', einheit: 'anzahl' },
  moni_network_transmit_errors: { name: 'Network transmit errors', einheit: 'anzahl' },
  moni_network_receive_drops: { name: 'Dropped packets received', einheit: 'anzahl' },
  moni_network_transmit_drops: { name: 'Dropped packets sent', einheit: 'anzahl' },
  moni_container_network_receive_bytes: { name: 'Container network received', einheit: 'bytes' },
  moni_container_network_transmit_bytes: { name: 'Container network sent', einheit: 'bytes' },
  moni_tcp_connections: { name: 'TCP connections', einheit: 'anzahl' },
  moni_container_tcp_connections: { name: 'TCP connections in the container', einheit: 'anzahl' },
  moni_container_up: { name: 'Container', einheit: 'zustand', schlecht: 'stopped', gut: 'running' },
  moni_container_cpu_usage_percent: { name: 'Container CPU', einheit: 'prozent' },
  moni_container_memory_usage_bytes: { name: 'Container memory', einheit: 'bytes' },
  moni_container_restarts: { name: 'Container restarts', einheit: 'anzahl' },
  moni_container_healthy: { name: 'Container health check', einheit: 'zustand', schlecht: 'health check failing', gut: 'healthy' },
  moni_docker_up: { name: 'Docker API', einheit: 'zustand', schlecht: 'unreachable', gut: 'reachable' },
  moni_snapshot_timestamp_seconds: { name: 'Snapshot time', einheit: 'anzahl' },
}

const ZAHL = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const EINS = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const GROESSEN = ['KB', 'MB', 'GB', 'TB']

function bytes(wert: number): string {
  if (Math.abs(wert) < 1024) return `${ZAHL.format(wert)} B`
  let w = wert
  let i = -1
  do { w /= 1024; i++ } while (Math.abs(w) >= 1024 && i < GROESSEN.length - 1)
  return `${EINS.format(w)} ${GROESSEN[i]}`
}

export const metrikName = (metric: string) => METRIKEN[metric]?.name ?? metric
export const istZustand = (metric: string) => METRIKEN[metric]?.einheit === 'zustand'

export function formatWert(metric: string, wert: number | null | undefined): string {
  if (typeof wert !== 'number' || !Number.isFinite(wert)) return 'no data'
  const m = METRIKEN[metric]
  switch (m?.einheit) {
    case 'prozent': return `${ZAHL.format(wert)} %`
    case 'celsius': return `${ZAHL.format(wert)} °C`
    case 'bytes': return bytes(wert)
    case 'bytes_je_s': return `${bytes(wert)}/s`
    case 'dauer': return dauer(wert)
    case 'zustand': return (wert === 0 ? m.schlecht : m.gut) ?? ZAHL.format(wert)
    default: return ZAHL.format(wert)
  }
}

const LABEL: Record<string, string> = { mountpoint: 'Mount point', name: 'Container', zone: 'Zone', interface: 'Interface' }
export const labelName = (key: string) => LABEL[key] ?? key
export const labelText = (labels: Record<string, string>) =>
  Object.entries(labels).map(([k, v]) => `${labelName(k)} ${v}`).join(', ')
