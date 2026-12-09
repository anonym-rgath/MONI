import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

const H1 = 'h1[tabindex="-1"]'

// A tab change (server detail, account) is not a page change: state stays, focus stays on the tab.
// Exceptions: a click on the active tab or the open page focuses the H1, as does a change after which focus
// would be on body or invisible (e.g. the user block in the mobile menu, which closes in the process).
export const page = (pathname: string) => pathname.replace(/^(\/server\/[^/]+|\/account)\/.*$/, '$1')

// D9: after a route change (not on the first load) the H1 of the new page gets focus.
// If the page loads lazily (React.lazy), only the loading state is in the DOM at first; then we wait for the H1.
export function FocusOnNavigate() {
  const location = useLocation()
  const pathname = page(location.pathname)
  const previous = useRef(pathname)
  // Click on the link of the address already open: new key, same URL. The H1 is already there, otherwise focus would stay on body.
  const url = location.pathname + location.search
  const latestAt = useRef({ url, key: location.key, pathname })
  useEffect(() => {
    const z = latestAt.current
    latestAt.current = { url, key: location.key, pathname }
    if (z.key === location.key || z.pathname !== pathname) return // first load; page changes are handled by the effect below
    const active = document.activeElement
    const gone = !active || active === document.body || active.checkVisibility?.() === false
    if (z.url === url || gone) document.querySelector<HTMLElement>(H1)?.focus()
  }, [url, location.key, pathname])
  useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    const focus = () => { const h = document.querySelector<HTMLElement>(H1); h?.focus(); return Boolean(h) }
    if (focus()) return
    const observer = new MutationObserver(() => { if (focus()) observer.disconnect() })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect() // the next change or unmount ends the wait
  }, [pathname])
  return null
}
