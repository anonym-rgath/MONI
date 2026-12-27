import type { ReactNode } from 'react'
import { Toolbar } from './Toolbar'

// Heading plus a scrollable, keyboard-reachable region (role="region", named by the heading).
// single: the only block of its page; the page title or tab already names it, so the title is for screen readers only.
// left: what stands there instead, a filter or the number of entries.
// grouped: children are several <tbody> (one per group, e.g. per day) instead of rows.
export function Table({ id, title, below, header, action, grouped = false, single = false, left, children }: { id: string; title: string; below?: string; header: string[]; action?: ReactNode; grouped?: boolean; single?: boolean; left?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      {(!single || left || action) && (
        <Toolbar left={single ? left : (
          <>
            <h2 id={id} className="m-0 text-title font-semibold tracking-tight">{title}</h2>
            {below && <p className="m-0 text-sm text-muted">{below}</p>}
          </>
        )}>{action}</Toolbar>
      )}
      <div className="scroll-hint rounded-[20px]">
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be keyboard-reachable (WCAG 2.1.1) */}
        <div role="region" {...(single ? { 'aria-label': title } : { 'aria-labelledby': id })} tabIndex={0} className="relative overflow-x-auto card p-2">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-muted">
                {header.map((k) => <th key={k} scope="col" className="eyebrow bg-surface-2 px-3 py-2.5 whitespace-nowrap first:rounded-l-xl last:rounded-r-xl">{k}</th>)}
              </tr>
            </thead>
            {grouped ? children : <tbody>{children}</tbody>}
          </table>
        </div>
      </div>
    </section>
  )
}

// wrap: long values without spaces (paths) wrap instead of widening the table
export const RowHeader = ({ children, wrap = false }: { children: ReactNode; wrap?: boolean }) => <th scope="row" className={`px-3 py-3.5 font-medium ${wrap ? 'break-all' : 'whitespace-nowrap'}`}>{children}</th>
export const Cell = ({ children, num = false, colSpan }: { children: ReactNode; num?: boolean; colSpan?: number }) => (
  <td colSpan={colSpan} className={`px-3 py-3.5 ${num ? 'num whitespace-nowrap' : ''}`}>{children}</td>
)
