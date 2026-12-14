import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { t } from '../strings/en'
import { ErrorBoundary } from './ErrorBoundary'
import { page } from './FocusOnNavigate'
import { Sidebar } from './Sidebar'

export function Frame({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const [isOpen, setIsOpen] = useState(false)
  const close = useCallback(() => setIsOpen(false), [])
  const button = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  const restoreFocus = useRef(false)
  // Escape and backdrop cancel: focus returns to the menu button. A click on a navigation link does not; there focus belongs to the new page.
  const cancel = useCallback(() => { restoreFocus.current = true; setIsOpen(false) }, [])
  // On opening, focus jumps to the first link, not into the search (on a phone the search field opens the keyboard over the menu).
  useEffect(() => {
    if (isOpen) document.getElementById('seitenleiste')?.querySelector<HTMLElement>('a')?.focus()
    else if (wasOpen.current && restoreFocus.current) button.current?.focus()
    if (!isOpen) restoreFocus.current = false
    wasOpen.current = isOpen
  }, [isOpen])
  // At desktop width the sidebar is always visible: an open overlay would leave the content inert.
  useEffect(() => {
    const desktop = matchMedia('(min-width: 48rem)')
    const onChange = () => { if (desktop.matches) setIsOpen(false) }
    desktop.addEventListener('change', onChange)
    return () => desktop.removeEventListener('change', onChange)
  }, [])
  return (
    <>
      <a className="skip" href="#content">{t('frame.skipToContent')}</a>
      <div className="md:flex">
        {isOpen && <button type="button" aria-label={t('frame.closeMenu')} onClick={cancel} className="fixed inset-0 z-10 cursor-pointer bg-text/30 md:hidden" />}
        <Sidebar isOpen={isOpen} onClose={close} onCancel={cancel} />
        {/* while the menu is open, the content behind it is out of reach for Tab and screen readers */}
        <div className="min-w-0 flex-1" inert={isOpen}>
          <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface px-5 py-2 md:hidden">
            <div className="num flex items-center gap-2.5 text-lg font-medium">
              <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-text" />
              <span>{t('app.name')}</span>
            </div>
            <button ref={button} type="button" aria-expanded={isOpen} aria-controls="seitenleiste" onClick={() => setIsOpen(!isOpen)}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-control px-3 text-sm">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 fill-none stroke-current" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              {t('frame.menu')}
            </button>
          </header>
          <main id="content" tabIndex={-1} className="mx-auto flex max-w-310 flex-col gap-6 px-5 pt-7 pb-12">
            {/* a page render error leaves the sidebar in place; a page change resets the boundary */}
            <ErrorBoundary key={page(pathname)}>{children}</ErrorBoundary>
          </main>
        </div>
      </div>
    </>
  )
}
