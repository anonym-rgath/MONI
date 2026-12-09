import type { ReactNode } from 'react'
import { t, type TextSchluessel } from '../../strings/en'
import { Seitenkopf } from '../../ui/PageHeader'
import { useTitel } from '../../ui/useTitle'

// Rahmen aller Verwaltungsseiten (nur Admins, die Route ist geschützt): Seitenkopf mit Brotkrumen; die Bereichsnavigation liegt in der Seitenleiste.
export function Verwaltung({ titel, children }: { titel: TextSchluessel; children: ReactNode }) {
  const text = t(titel)
  useTitel(text)
  return (
    <>
      <Seitenkopf titel={text} brotkrumen={[{ text: t('rahmen.verwaltung') }, { text }]} />
      {children}
    </>
  )
}
