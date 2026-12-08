import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

const H1 = 'h1[tabindex="-1"]'

// Ein Reiterwechsel (Serverdetail, Konto) ist kein Seitenwechsel: Zustand bleibt, der Fokus bleibt am Reiter.
// Ausnahmen: Klick auf den aktiven Reiter bzw. die offene Seite fokussiert die H1, ebenso ein Wechsel, nach dem der Fokus
// auf body läge oder unsichtbar wäre (z. B. Benutzerblock im mobilen Menü, das sich dabei schließt).
export const seite = (pathname: string) => pathname.replace(/^(\/server\/[^/]+|\/konto)\/.*$/, '$1')

// D9: Nach einem Routenwechsel (nicht beim ersten Laden) bekommt die H1 der neuen Seite den Fokus.
// Lädt die Seite nach (React.lazy), steht zuerst nur der Ladezustand im DOM; dann wird auf die H1 gewartet.
export function FokusNachWechsel() {
  const ort = useLocation()
  const pathname = seite(ort.pathname)
  const vorher = useRef(pathname)
  // Klick auf den Link der schon offenen Adresse: neuer key, gleiche URL. Die H1 steht schon, sonst bliebe der Fokus auf body.
  const url = ort.pathname + ort.search
  const zuletzt = useRef({ url, key: ort.key, pathname })
  useEffect(() => {
    const z = zuletzt.current
    zuletzt.current = { url, key: ort.key, pathname }
    if (z.key === ort.key || z.pathname !== pathname) return // erstes Laden; Seitenwechsel übernimmt der Effekt unten
    const aktiv = document.activeElement
    const weg = !aktiv || aktiv === document.body || aktiv.checkVisibility?.() === false
    if (z.url === url || weg) document.querySelector<HTMLElement>(H1)?.focus()
  }, [url, ort.key, pathname])
  useEffect(() => {
    if (vorher.current === pathname) return
    vorher.current = pathname
    const fokus = () => { const h = document.querySelector<HTMLElement>(H1); h?.focus(); return Boolean(h) }
    if (fokus()) return
    const beobachter = new MutationObserver(() => { if (fokus()) beobachter.disconnect() })
    beobachter.observe(document.body, { childList: true, subtree: true })
    return () => beobachter.disconnect() // nächster Wechsel oder Abbau beendet das Warten
  }, [pathname])
  return null
}
