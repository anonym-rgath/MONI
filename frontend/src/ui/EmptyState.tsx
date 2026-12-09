import type { ReactNode } from 'react'

// Empty state: a sentence and, if possible, the next step (D12).
export function EmptyState({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 card px-5 py-6">
      <p className="m-0">{text}</p>
      {children}
    </div>
  )
}
