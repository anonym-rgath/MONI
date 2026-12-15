import { describe, expect, test } from 'vitest'
import { formatValue, labelText, METRICS } from './metrics'

describe('formatValue', () => {
  test.each([
    ['moni_host_cpu_usage_percent', 81.5, '81.5 %'],
    ['moni_host_temperature_celsius', 66, '66 °C'],
    ['moni_host_memory_total_bytes', 2147483648, '2.0 GB'],
    ['moni_filesystem_used_bytes', 512, '512 B'],
    ['moni_filesystem_used_bytes', 1536, '1.5 KB'],
    ['moni_filesystem_size_bytes', 3 * 1024 ** 4, '3.0 TB'],
    ['moni_host_uptime_seconds', 7200, '2 h'],
    ['moni_container_restarts', 1234, '1,234'],
    ['moni_host_load1', 0.52, '0.5'],
    ['moni_server_up', 0, 'unreachable'],
    ['moni_server_up', 1, 'reachable'],
    ['moni_container_up', 0, 'stopped'],
    ['moni_container_healthy', 0, 'health check failing'],
    ['moni_docker_up', 0, 'unreachable'],
    ['moni_host_cpu_usage_percent', null, 'no data'],
    ['moni_host_cpu_usage_percent', NaN, 'no data'],
    ['moni_cert_days_left', 6.5, '6.5 d'],
    ['unknown_metric', 3, '3'],
  ])('%s %s -> %s', (m, w, text) => { expect(formatValue(m, w)).toBe(text) })

  test('bytes_per_s appends /s', () => {
    METRICS['t'] = { name: 't', unit: 'bytes_per_s' }
    expect(formatValue('t', 2048)).toBe('2.0 KB/s')
    delete METRICS['t']
  })
})

test('labelText', () => {
  expect(labelText({ mountpoint: '/var' })).toBe('Mount point /var')
  expect(labelText({ name: 'photoprism' })).toBe('Container photoprism')
  expect(labelText({ zone: 'cpu', interface: 'eth0', foo: 'x' })).toBe('Zone cpu, Interface eth0, foo x')
  expect(labelText({ cert: 'agent', channel: 'hook' })).toBe('Certificate agent, Channel hook')
  expect(labelText({})).toBe('')
})
