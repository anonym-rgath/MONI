export type Tone = 'ok' | 'warn' | 'crit' | 'neutral'
const COLOR: Record<Tone, string> = { ok: 'bg-ok-bg text-ok', warn: 'bg-warn-bg text-warn', crit: 'bg-crit-bg text-crit', neutral: 'bg-surface-2 text-muted' }

// Status always as text; the color only supports (D11).
export function StatusBadge({ tone, id, children }: { tone: Tone; id?: string; children: string }) {
  return <span id={id} className={`rounded-full px-2.5 py-0.5 text-[0.8125rem] font-medium ${COLOR[tone]}`}>{children}</span>
}
