import type { ReactNode } from 'react'
import { t, type TextSchluessel } from '../../texte/de'
import { useTitel } from '../../ui/useTitel'

// Rahmen aller Verwaltungsseiten (nur Admins, die Route ist geschützt): H1 und Seitentitel; die Bereichsnavigation liegt in der Seitenleiste.
export function Verwaltung({ titel, children }: { titel: TextSchluessel; children: ReactNode }) {
  const text = t(titel)
  useTitel(text)
  return (
    <>
      <h1 tabIndex={-1} className="m-0 text-[1.625rem] leading-tight font-medium">{text}</h1>
      {children}
    </>
  )
}
