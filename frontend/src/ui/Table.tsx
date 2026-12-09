import type { ReactNode } from 'react'

// Heading plus a scrollable, keyboard-reachable region (role="region", named by the heading).
export function Table({ id, title, below, header, action, children }: { id: string; title: string; below?: string; header: string[]; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id={id} className="m-0 text-[1.0625rem] font-medium">{title}</h2>
          {below && <p className="m-0 text-sm text-muted">{below}</p>}
        </div>
        {action}
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be keyboard-reachable (WCAG 2.1.1) */}
      <div role="region" aria-labelledby={id} tabIndex={0} className="overflow-x-auto card">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-border text-muted">
              {header.map((k) => <th key={k} scope="col" className="px-4 py-2.5 font-medium whitespace-nowrap">{k}</th>)}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  )
}

// wrap: long values without spaces (paths) wrap instead of widening the table
export const RowHeader = ({ children, wrap = false }: { children: ReactNode; wrap?: boolean }) => <th scope="row" className={`px-4 py-2.5 font-medium ${wrap ? 'break-all' : 'whitespace-nowrap'}`}>{children}</th>
export const Cell = ({ children, num = false, colSpan }: { children: ReactNode; num?: boolean; colSpan?: number }) => (
  <td colSpan={colSpan} className={`px-4 py-2.5 ${num ? 'num whitespace-nowrap' : ''}`}>{children}</td>
)
