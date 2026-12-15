import { createContext, use, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'

export type AppearanceChoice = 'auto' | 'light' | 'dark'
const KEY = 'moni.appearance' // comfort values only in localStorage, never secrets (D5); see also ui/Columns
const CHOICES: readonly AppearanceChoice[] = ['auto', 'light', 'dark']
const LIGHT = '(prefers-color-scheme: light)'

function read(): AppearanceChoice {
  try {
    const w = localStorage.getItem(KEY)
    return CHOICES.find((x) => x === w) ?? 'auto'
  } catch {
    return 'auto'
  }
}

const ContextValue = createContext<{ choice: AppearanceChoice; set: (w: AppearanceChoice) => void } | null>(null)

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<AppearanceChoice>(read)
  const [systemLight, setSystemLight] = useState(() => matchMedia(LIGHT).matches)

  useLayoutEffect(() => {
    const mq = matchMedia(LIGHT)
    const onChange = () => setSystemLight(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const light = choice === 'auto' ? systemLight : choice === 'light'
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark'
  }, [light])

  const set = useCallback((w: AppearanceChoice) => {
    setChoice(w)
    try {
      localStorage.setItem(KEY, w)
    } catch {
      /* convenience value; without storage the choice applies only until reload */
    }
  }, [])

  const value = useMemo(() => ({ choice, set }), [choice, set])
  return <ContextValue value={value}>{children}</ContextValue>
}

export function useAppearance() {
  const k = use(ContextValue)
  if (!k) throw new Error('AppearanceProvider missing')
  return k
}
