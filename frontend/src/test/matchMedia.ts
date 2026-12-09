import { vi } from 'vitest'

type Listener = (e: { matches: boolean }) => void

// Listeners are kept; switchSystem() fires them like a change of the system setting.
let light = false
const listener = new Set<Listener>()

export function mockMatchMedia({ light: start }: { light: boolean }) {
  light = start
  listener.clear()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return light && query.includes('light') },
    media: query,
    addEventListener: (_: string, h: Listener) => listener.add(h),
    removeEventListener: (_: string, h: Listener) => listener.delete(h),
  }))
}

export function switchSystem(next: boolean) {
  light = next
  listener.forEach((h) => h({ matches: next }))
}
