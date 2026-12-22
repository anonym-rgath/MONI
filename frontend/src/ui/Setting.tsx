import { useId, type ReactNode } from 'react'

// One topic on a settings page (CONTRIBUTING, "Page layout"): title and text on the left, the card on the right; stacked on narrow screens.
export function Setting({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 text-title font-semibold tracking-tight">{title}</h2>
        <p className="m-0 text-sm text-muted">{text}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-4 card p-5">{children}</div>
    </section>
  )
}
