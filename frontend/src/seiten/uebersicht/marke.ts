import type { TextSchluessel } from '../../texte/de'
import type { Ton } from '../../ui/Statusmarke'
import type { Zustand } from './dringlichkeit'

export const MARKE: Record<Zustand, { text: TextSchluessel; ton: Ton; rand: string }> = {
  fehler: { text: 'status.nichtErreichbar', ton: 'crit', rand: 'border-t-crit' },
  kritisch: { text: 'status.kritisch', ton: 'crit', rand: 'border-t-crit' },
  warnung: { text: 'status.warnung', ton: 'warn', rand: 'border-t-warn' },
  ok: { text: 'status.ok', ton: 'ok', rand: 'border-t-ok' },
  unbekannt: { text: 'status.unbekannt', ton: 'neutral', rand: 'border-t-muted' },
  stumm: { text: 'status.stumm', ton: 'neutral', rand: 'border-t-muted' },
  deaktiviert: { text: 'status.deaktiviert', ton: 'neutral', rand: 'border-t-muted' },
}
