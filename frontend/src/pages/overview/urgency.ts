import type { Alert, Server } from '../../api/types'

export type State = 'error' | 'critical' | 'warning' | 'ok' | 'unknown' | 'muted' | 'disabled'
const RANG: Record<State, number> = { error: 0, critical: 1, warning: 2, ok: 3, unknown: 3, muted: 4, disabled: 5 }

// Critical first; the order applies everywhere open alerts of a server are listed.
export const openAlerts = (serverId: number, alerts: Alert[]) =>
  alerts.filter((a) => a.state === 'firing' && a.server.id === serverId).sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'))

export function state(server: Server, alerts: Alert[], now = Date.now()): State {
  if (!server.enabled) return 'disabled'
  if (server.status === 'unreachable' || server.status === 'error') return 'error'
  const isOpen = openAlerts(server.id, alerts)
  if (isOpen.some((a) => a.severity === 'critical')) return 'critical'
  if (isOpen.length > 0) return 'warning'
  if (server.muted_until && Date.parse(server.muted_until) > now) return 'muted'
  return server.status === 'unknown' ? 'unknown' : 'ok'
}

// Smaller number = more urgent: error/unreachable < critical alert < warning < OK < muted < disabled.
export const urgency = (server: Server, alerts: Alert[], now = Date.now()) => RANG[state(server, alerts, now)]

export const sortRows = (servers: Server[], alerts: Alert[], now = Date.now()) =>
  [...servers].sort((a, b) => urgency(a, alerts, now) - urgency(b, alerts, now) || a.name.localeCompare(b.name))

// A server needs attention on error/unreachable or an open firing alert (even when muted).
export const brauchtAufmerksamkeit = (server: Server, alerts: Alert[]) =>
  server.enabled && (server.status === 'unreachable' || server.status === 'error' || openAlerts(server.id, alerts).length > 0)
