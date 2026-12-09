import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'
import * as axeMatchers from 'vitest-axe/matchers'
import { mockMatchMedia } from './matchMedia'
import { server } from './server'

expect.extend(axeMatchers)

// axe checks icons via canvas; jsdom reports that as "Not implemented" (noise), null is the honest answer.
HTMLCanvasElement.prototype.getContext = () => null

// jsdom knows neither <dialog>.showModal nor ResizeObserver (Recharts). The Esc handler mimics browser behavior: cancel, then close.
HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
HTMLDialogElement.prototype.close = function () {
  if (!this.open) return
  this.removeAttribute('open')
  this.dispatchEvent(new Event('close'))
}
document.addEventListener('keydown', (e) => {
  const d = e.key === 'Escape' ? document.querySelector('dialog[open]') : null
  if (d && d.dispatchEvent(new Event('cancel', { cancelable: true }))) (d as HTMLDialogElement).close()
})
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } // not stubGlobal: afterEach removes stubs

// jsdom does not know matchMedia; default: the system is dark.
mockMatchMedia({ light: false })

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterAll(() => server.close())

afterEach(() => {
  cleanup()
  server.resetHandlers()
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  vi.unstubAllGlobals()
  mockMatchMedia({ light: false })
})
