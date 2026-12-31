import { useRef, useState } from 'react'
import { ApiError } from '../api/client'
import { t } from '../strings/en'
import { Dialog } from './Dialog'
import { Notice } from './Notice'
import { Button } from './Button'

// Shared helpers for action results: error text, status message and confirmation.

// API texts (detail) appear unchanged (D12); everything else gets the generic text.
export const errorText = (e: unknown) => (e instanceof ApiError ? e.detail : t('error.generic'))

// Result of an action; the region is always in the DOM so screen readers announce the new text (D11).
// Empty it is out of the flow, so that it leaves no gap.
// sticky: stays in view while scrolling, for lists whose deleted entry can be far below the top (top-18 clears the mobile header).
export function Message({ text, sticky = false }: { text: string; sticky?: boolean }) {
  return <div role="status" className={`empty:absolute ${sticky ? 'sticky top-18 z-1 md:top-2' : ''}`}>{text && <p className="m-0 rounded-lg bg-surface-2 px-3 py-2.5 text-sm">{text}</p>}</div>
}


// The content alone, when the dialog already exists (agent tokens switch views inside one dialog).
export function ConfirmContent({ text, action, onClose, onConfirm }: { text: string; action: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const lock = useRef(false) // as in the form: also catches two clicks in the same tick
  async function go() {
    if (lock.current) return
    lock.current = true
    setRunning(true)
    setError(null)
    try {
      await onConfirm()
      onClose()
    } catch (e) {
      setError(errorText(e))
      setRunning(false)
      lock.current = false
    }
  }
  return (
    <>
      <p className="m-0">{text}</p>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        {/* Not disabled: the browser would take the focus away, and after an error the keyboard would be nowhere. The lock stops repeats. */}
        <Button kind="primary" aria-disabled={running} onClick={() => void go()}>{action}</Button>
        <Button onClick={onClose}>{t('admin.cancel')}</Button>
      </div>
    </>
  )
}

// Confirmation before actions with consequences. API errors (such as the protected last admin) show in the dialog; it closes only on success.
export function Confirm({ title, text, action, isOpen, onClose, onConfirm }:
  { title: string; text: string; action: string; isOpen: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  return (
    <Dialog title={title} isOpen={isOpen} onClose={onClose}>
      <ConfirmContent text={text} action={action} onClose={onClose} onConfirm={onConfirm} />
    </Dialog>
  )
}
