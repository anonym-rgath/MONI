import { useEffect, useId, useRef, type ReactNode } from 'react'

// Native <dialog> with showModal(): focus stays in the dialog, Esc closes. Focus returns to the trigger.
// The content is in the DOM only while the dialog is open; that way every opening starts with empty inputs.
// locked: shows unconfirmed one-time values, Esc must not close it (the content would vanish with the value).
export function Dialog({ title, isOpen, onClose, wide = false, locked = false, children }:
  { title: string; isOpen: boolean; onClose: () => void; wide?: boolean; locked?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const trigger = useRef<Element | null>(null)
  const titleId = useId()

  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (isOpen && !d.open) {
      trigger.current = document.activeElement
      d.showModal()
    } else if (!isOpen && d.open) d.close()
  }, [isOpen])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => { if (locked) e.preventDefault() }}
      onClose={() => {
        // Chrome closes on the second Esc without user action despite preventDefault; then reopen at once
        if (locked && isOpen) { ref.current?.showModal(); return }
        onClose()
        if (trigger.current instanceof HTMLElement) trigger.current.focus()
      }}
      className={`m-auto ${wide ? 'w-[min(92vw,46rem)]' : 'w-[min(92vw,30rem)]'} card max-h-[92dvh] overflow-y-auto p-5 text-text backdrop:bg-[rgb(0_0_0/0.6)]`}
    >
      {isOpen && (
        <div className="flex flex-col gap-4">
          <h2 id={titleId} className="m-0 text-title font-semibold tracking-tight">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  )
}
