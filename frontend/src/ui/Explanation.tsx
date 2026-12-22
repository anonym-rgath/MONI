import type { ReactNode } from 'react'

// Longer explanation, closed by default: the page header has room for one sentence only. A printout shows it open (app.css).
export function Explanation({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="max-w-3xl text-sm text-muted">
      <summary className="w-fit cursor-pointer py-1 font-medium text-text-2 hover:text-text">{title}</summary>
      <p className="m-0 pt-1">{children}</p>
    </details>
  )
}
