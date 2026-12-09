import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { t } from '../texte/en'
import { Fehlergrenze } from './Fehlergrenze'
import { seite } from './FokusNachWechsel'
import { Seitenleiste } from './Seitenleiste'

export function Rahmen({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  const [offen, setOffen] = useState(false)
  const schliessen = useCallback(() => setOffen(false), [])
  const knopf = useRef<HTMLButtonElement>(null)
  const warOffen = useRef(false)
  const fokusZurueck = useRef(false)
  // Escape und Hintergrund brechen ab: der Fokus kehrt zum Menüknopf zurück. Ein Klick auf einen Navigationslink nicht, dort gehört der Fokus der neuen Seite.
  const abbrechen = useCallback(() => { fokusZurueck.current = true; setOffen(false) }, [])
  // Beim Öffnen springt der Fokus auf den ersten Link, nicht in die Suche (das Suchfeld öffnet auf dem Telefon die Tastatur über dem Menü).
  useEffect(() => {
    if (offen) document.getElementById('seitenleiste')?.querySelector<HTMLElement>('a')?.focus()
    else if (warOffen.current && fokusZurueck.current) knopf.current?.focus()
    if (!offen) fokusZurueck.current = false
    warOffen.current = offen
  }, [offen])
  return (
    <>
      <a className="skip" href="#inhalt">{t('rahmen.zumInhalt')}</a>
      <div className="md:flex">
        {offen && <button type="button" aria-label={t('rahmen.menueSchliessen')} onClick={abbrechen} className="fixed inset-0 z-10 cursor-pointer bg-text/30 md:hidden" />}
        <Seitenleiste offen={offen} onSchliessen={schliessen} onAbbrechen={abbrechen} />
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface px-5 py-2 md:hidden">
            <div className="num flex items-center gap-2.5 text-lg font-medium">
              <span aria-hidden="true" className="size-2.5 rounded-full border-2 border-text" />
              <span>{t('app.name')}</span>
            </div>
            <button ref={knopf} type="button" aria-expanded={offen} aria-controls="seitenleiste" onClick={() => setOffen(!offen)}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-control px-3 text-sm">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 fill-none stroke-current" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              {t('rahmen.menue')}
            </button>
          </header>
          <main id="inhalt" tabIndex={-1} className="mx-auto flex max-w-310 flex-col gap-6 px-5 pt-7 pb-12">
            {/* Renderfehler einer Seite lassen die Seitenleiste stehen; ein Seitenwechsel setzt die Grenze zurück */}
            <Fehlergrenze key={seite(pathname)}>{children}</Fehlergrenze>
          </main>
        </div>
      </div>
    </>
  )
}
