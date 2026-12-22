import type { ReactNode } from 'react'
import { t } from '../strings/en'

// Row above a list: filters or the number of entries on the left, columns and export on the right.
export function Toolbar({ left, children }: { left?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">{left}</div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

// Only for lists that are loaded in full; a paged list does not know its number.
export const Count = ({ n }: { n: number | undefined }) =>
  n === undefined ? null : <span className="text-muted">{n === 1 ? t('list.countOne') : t('list.countMany', { n })}</span>
