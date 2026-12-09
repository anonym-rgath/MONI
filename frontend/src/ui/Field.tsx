import { useId, type InputHTMLAttributes, type Ref } from 'react'

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  notice?: string
  error?: string
  ref?: Ref<HTMLInputElement> // React 19: ref is a normal prop and reaches the input via rest
}

// Label via htmlFor, hint and error via aria-describedby (D11).
export function Field({ label, notice, error, id, className = '', ...rest }: FieldProps) {
  const auto = useId()
  const fieldId = id ?? auto
  const description = [notice && `${fieldId}-hinweis`, error && `${fieldId}-fehler`].filter(Boolean).join(' ') || undefined
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={fieldId} className="text-sm font-medium">{label}</label>
      <input
        {...rest}
        id={fieldId}
        aria-describedby={description}
        aria-invalid={error ? true : undefined}
        className={`min-h-11 rounded-lg border border-control bg-bg px-3 text-text ${className}`}
      />
      {notice && <span id={`${fieldId}-hinweis`} className="text-sm text-muted">{notice}</span>}
      {error && <span id={`${fieldId}-fehler`} className="text-sm text-crit">{error}</span>}
    </div>
  )
}
