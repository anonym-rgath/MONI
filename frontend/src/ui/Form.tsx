import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { t } from '../strings/en'
import { Notice } from './Notice'
import { Button } from './Button'
import { errorText } from './Messages'

// Locks the submit button during the request, shows ApiError.detail at the top; the inputs belong to the children and stay.
export function Form({ onSubmit, submit, children }: { onSubmit: () => Promise<void> | void; submit: string; children: ReactNode }) {
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const lock = useRef(false) // faster than state: also catches two submits in the same tick

  async function send(e: FormEvent) {
    e.preventDefault()
    if (lock.current) return
    lock.current = true
    setRunning(true)
    setError(null)
    try {
      await onSubmit()
    } catch (err) {
      setError(errorText(err))
    } finally {
      lock.current = false
      setRunning(false)
    }
  }

  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-4.5">
      {error && <Notice kind="error">{error}</Notice>}
      {children}
      <Button kind="primary" type="submit" disabled={running} className="sm:self-start">{running ? t('form.sending') : submit}</Button>
    </form>
  )
}
