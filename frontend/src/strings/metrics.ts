import { duration } from '../ui/Time'

// Plain names for the manager's metrics (backend/moni/metrics_model.py HELP plus the derived ones in alert_rules.DERIVED);
// shared by alerts and history.
export type Unit = 'percent' | 'celsius' | 'bytes' | 'bytes_per_s' | 'count' | 'duration' | 'state' | 'days'
interface MetricInfo { name: string; unit: Unit; bad?: string; good?: string } // bad/good: state word for value 0 and 1

export const METRICS: Record<string, MetricInfo> = {
  moni_server_up: { name: 'Server', unit: 'state', bad: 'unreachable', good: 'reachable' },
  moni_host_cpu_usage_percent: { name: 'CPU usage', unit: 'percent' },
  moni_host_load1: { name: 'Load (1 minute)', unit: 'count' },
  moni_host_load5: { name: 'Load (5 minutes)', unit: 'count' },
  moni_host_load15: { name: 'Load (15 minutes)', unit: 'count' },
  moni_host_memory_total_bytes: { name: 'Total memory', unit: 'bytes' },
  moni_host_memory_used_bytes: { name: 'Used memory', unit: 'bytes' },
  moni_host_memory_usage_percent: { name: 'Memory usage', unit: 'percent' },
  moni_host_swap_used_bytes: { name: 'Used swap', unit: 'bytes' },
  moni_host_uptime_seconds: { name: 'Uptime', unit: 'duration' },
  moni_host_processes: { name: 'Processes', unit: 'count' },
  moni_host_temperature_celsius: { name: 'Temperature', unit: 'celsius' },
  moni_filesystem_size_bytes: { name: 'File system size', unit: 'bytes' },
  moni_filesystem_used_bytes: { name: 'File system used', unit: 'bytes' },
  moni_filesystem_usage_percent: { name: 'File system usage', unit: 'percent' },
  moni_network_receive_bytes: { name: 'Network received', unit: 'bytes' },
  moni_network_transmit_bytes: { name: 'Network sent', unit: 'bytes' },
  moni_network_receive_packets: { name: 'Packets received', unit: 'count' },
  moni_network_transmit_packets: { name: 'Packets sent', unit: 'count' },
  moni_network_receive_errors: { name: 'Network receive errors', unit: 'count' },
  moni_network_transmit_errors: { name: 'Network transmit errors', unit: 'count' },
  moni_network_receive_drops: { name: 'Dropped packets received', unit: 'count' },
  moni_network_transmit_drops: { name: 'Dropped packets sent', unit: 'count' },
  moni_container_network_receive_bytes: { name: 'Container network received', unit: 'bytes' },
  moni_container_network_transmit_bytes: { name: 'Container network sent', unit: 'bytes' },
  moni_tcp_connections: { name: 'TCP connections', unit: 'count' },
  moni_container_tcp_connections: { name: 'TCP connections in the container', unit: 'count' },
  moni_container_up: { name: 'Container', unit: 'state', bad: 'stopped', good: 'running' },
  moni_container_cpu_usage_percent: { name: 'Container CPU', unit: 'percent' },
  moni_container_memory_usage_bytes: { name: 'Container memory', unit: 'bytes' },
  moni_container_restarts: { name: 'Container restarts', unit: 'count' },
  moni_container_healthy: { name: 'Container health check', unit: 'state', bad: 'health check failing', good: 'healthy' },
  moni_docker_up: { name: 'Docker API', unit: 'state', bad: 'unreachable', good: 'reachable' },
  moni_snapshot_timestamp_seconds: { name: 'Snapshot time', unit: 'count' },
  moni_filesystem_days_until_full: { name: 'Days until file system full (forecast)', unit: 'days' },
  moni_cert_days_left: { name: 'Days until certificate expires', unit: 'days' },
  moni_alert_delivery_failures: { name: 'Failed alert deliveries (24 h)', unit: 'count' },
}

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const ONE = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const SIZES = ['KB', 'MB', 'GB', 'TB']

function bytes(value: number): string {
  if (Math.abs(value) < 1024) return `${NUMBER.format(value)} B`
  let w = value
  let i = -1
  do { w /= 1024; i++ } while (Math.abs(w) >= 1024 && i < SIZES.length - 1)
  return `${ONE.format(w)} ${SIZES[i]}`
}

export const metricName = (metric: string) => METRICS[metric]?.name ?? metric
export const isState = (metric: string) => METRICS[metric]?.unit === 'state'

export function formatValue(metric: string, value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'no data'
  const m = METRICS[metric]
  switch (m?.unit) {
    case 'percent': return `${NUMBER.format(value)} %`
    case 'celsius': return `${NUMBER.format(value)} °C`
    case 'bytes': return bytes(value)
    case 'bytes_per_s': return `${bytes(value)}/s`
    case 'duration': return duration(value)
    case 'days': return `${NUMBER.format(value)} d`
    case 'state': return (value === 0 ? m.bad : m.good) ?? NUMBER.format(value)
    default: return NUMBER.format(value)
  }
}

const LABEL: Record<string, string> = { mountpoint: 'Mount point', name: 'Container', zone: 'Zone', interface: 'Interface', cert: 'Certificate', channel: 'Channel' }
export const labelName = (key: string) => LABEL[key] ?? key
export const labelText = (labels: Record<string, string>) =>
  Object.entries(labels).map(([k, v]) => `${labelName(k)} ${v}`).join(', ')
