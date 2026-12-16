import type { StringKey } from '../../strings/en'
import type { Tone } from '../../ui/StatusBadge'
import type { State } from './urgency'

export const MARKER: Record<State, { text: StringKey; tone: Tone}> = {
  error: { text: 'status.unreachable', tone: 'crit' },
  critical: { text: 'status.critical', tone: 'crit' },
  warning: { text: 'status.warning', tone: 'warn' },
  ok: { text: 'status.ok', tone: 'ok' },
  unknown: { text: 'status.unknown', tone: 'neutral' },
  muted: { text: 'status.muted', tone: 'neutral' },
  disabled: { text: 'status.disabled', tone: 'neutral' },
}

// Server kind as text ("Manager · local"); sidebar and table show the same.
type Kind = { is_local: boolean; security: string | null; connection?: 'pull' | 'push' }
export const kind = (s: Kind): StringKey =>
  s.is_local ? 'card.managerLocal' : s.connection === 'push' ? 'card.agentPush' : s.security === 'mtls' ? 'card.agentMtls' : 'card.agentToken'

// Short form for the narrow sidebar ("Manager", "mTLS", "Token").
export const kindShort = (s: Kind): StringKey =>
  s.is_local ? 'card.managerShort' : s.connection === 'push' ? 'card.pushShort' : s.security === 'mtls' ? 'card.mtlsShort' : 'card.tokenShort'
