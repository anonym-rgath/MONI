export type Tone = 'ok' | 'warn' | 'crit' | 'neutral'
const COLOR: Record<Tone, string> = { ok: 'bg-ok-bg text-ok-text', warn: 'bg-warn-bg text-warn-text', crit: 'bg-crit-bg text-crit-text', neutral: 'bg-surface-2 text-text-2 shadow-[inset_0_0_0_1px_var(--card-border)]' }

// Status always as text; the color only supports (D11).
export function StatusBadge({ tone, id, children }: { tone: Tone; id?: string; children: string }) {
  return (
    <span id={id} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-meta font-medium whitespace-nowrap ${COLOR[tone]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{children}
    </span>
  )
}
