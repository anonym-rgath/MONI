import { useId, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'

const RAND = 'rounded-lg border border-control bg-bg px-3 text-text'

export function Selection({ label, notice, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; notice?: string; children: ReactNode }) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <select {...rest} id={id} aria-describedby={notice ? `${id}-h` : undefined} className={`min-h-11 ${RAND}`}>{children}</select>
      {notice && <span id={`${id}-h`} className="text-sm text-muted">{notice}</span>}
    </div>
  )
}

export function Section({ label, notice, error, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; notice?: string; error?: string }) {
  const id = useId()
  const description = [notice && `${id}-h`, error && `${id}-f`].filter(Boolean).join(' ') || undefined
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      <textarea {...rest} id={id} rows={3} aria-describedby={description} aria-invalid={error ? true : undefined} className={`py-2 ${RAND}`} />
      {notice && <span id={`${id}-h`} className="text-sm text-muted">{notice}</span>}
      {error && <span id={`${id}-f`} className="text-sm text-crit-text">{error}</span>}
    </div>
  )
}

export function Checkbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-[var(--accent)]" />
      {label}
    </label>
  )
}

// Line and comma lists of the forms.
export const rows = (s: string) => s.split('\n').map((z) => z.trim()).filter(Boolean)
export const commaList = (s: string) => s.split(',').map((z) => z.trim()).filter(Boolean)
