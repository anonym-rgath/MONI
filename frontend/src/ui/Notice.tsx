import type { ReactNode } from 'react'

// Errors are announced at once (role="alert"), info politely (role="status"); status always also as text (D11).
export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error'; children: ReactNode }) {
  const color = kind === 'error' ? 'bg-crit-bg text-crit-text' : 'bg-surface-2 text-text'
  return <p role={kind === 'error' ? 'alert' : 'status'} className={`rounded-xl px-4 py-3 ${color}`}>{children}</p>
}
