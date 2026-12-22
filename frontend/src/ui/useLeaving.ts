import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

// Deleted list entry: call leave(id) once the server has confirmed. As the dialog closes, the entry fades out ([data-leaving]
// in app.css), then the list reloads and the focus, otherwise lost with the entry, moves to its neighbor.
// Spread entry(id) on every <tr> or <li> of the list.
export function useLeaving(reload: () => Promise<unknown>) {
  const [leaving, setLeaving] = useState<number | string | null>(null)
  const ref = useRef<HTMLElement>(null)
  const reloadNow = useEffectEvent(reload)

  useEffect(() => {
    if (leaving === null) return
    const el = ref.current // null if another reload has already removed it
    const targets = [el?.nextElementSibling, el?.previousElementSibling, el?.closest('[role="region"]')]
    void (async () => {
      await Promise.allSettled(el?.getAnimations?.().map((a) => a.finished) ?? []) // none with reduced motion; jsdom lacks the method
      await reloadNow()
      flushSync(() => setLeaving(null)) // entry gone first: the dialog's late close event would pull the focus back to its button
      if (document.activeElement !== document.body) return
      // the last entry can take the whole table with it, the page title is always there
      const target = targets.find((e) => e?.isConnected) ?? document.querySelector('h1[tabindex="-1"]')
      if (target instanceof HTMLElement) target.focus({ preventScroll: true })
    })()
  }, [leaving])

  const entry = (id: number | string) => ({
    ref: (leaving === id ? ref : undefined) as React.Ref<never>, // one hook for rows and cards
    tabIndex: -1,
    'data-leaving': leaving === id || undefined,
  })
  return { leave: setLeaving, entry }
}
