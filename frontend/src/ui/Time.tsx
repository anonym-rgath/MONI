import { useEffect, useState } from 'react'
import { t } from '../strings/en'

// Duration in the largest fitting unit ("12 min"); negative values (clock skew) count as 0.
export function duration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return t('time.seconds', { n: s })
  if (s < 3600) return t('time.minutes', { n: Math.floor(s / 60) })
  if (s < 86400) return t('time.hours', { n: Math.floor(s / 3600) })
  const days = Math.floor(s / 86400)
  return days === 1 ? t('time.day') : t('time.days', { n: days })
}
export const ago = (seconds: number) => t('time.ago', { duration: duration(seconds) })

// One-second tick only for display; triggers no query.
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return now
}

export const secondsSince = (ms: number, now: number) => (now - ms) / 1000

// Local time in the browser's locale; only the time of day if it is today.
export function local(ms: number, now: number): string {
  const today = new Date(now).toDateString() === new Date(ms).toDateString()
  return new Intl.DateTimeFormat(undefined, today ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' }).format(ms)
}
