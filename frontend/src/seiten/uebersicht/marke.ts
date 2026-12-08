import type { TextSchluessel } from '../../texte/de'
import type { Ton } from '../../ui/Statusmarke'
import type { Zustand } from './dringlichkeit'

export const MARKE: Record<Zustand, { text: TextSchluessel; ton: Ton}> = {
  fehler: { text: 'status.nichtErreichbar', ton: 'crit' },
  kritisch: { text: 'status.kritisch', ton: 'crit' },
  warnung: { text: 'status.warnung', ton: 'warn' },
  ok: { text: 'status.ok', ton: 'ok' },
  unbekannt: { text: 'status.unbekannt', ton: 'neutral' },
  stumm: { text: 'status.stumm', ton: 'neutral' },
  deaktiviert: { text: 'status.deaktiviert', ton: 'neutral' },
}

// Art des Servers als Text ("Manager · lokal"); Seitenleiste und Tabelle zeigen dasselbe.
export const art = (s: { is_local: boolean; security: string | null }): TextSchluessel =>
  s.is_local ? 'karte.managerLokal' : s.security === 'mtls' ? 'karte.agentMtls' : 'karte.agentToken'

// Kurzform für die schmale Seitenleiste ("Manager", "mTLS", "Token").
export const artKurz = (s: { is_local: boolean; security: string | null }): TextSchluessel =>
  s.is_local ? 'karte.managerKurz' : s.security === 'mtls' ? 'karte.mtlsKurz' : 'karte.tokenKurz'
