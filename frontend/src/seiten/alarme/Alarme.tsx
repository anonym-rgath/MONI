import type { ReactNode } from 'react'
import { useAlarme } from '../../api/abfragen'
import { useSitzung } from '../../auth/Sitzung'
import { t } from '../../texte/de'
import { Seitenkopf, type Reiter } from '../../ui/Seitenkopf'

// Rahmen aller Alarmseiten: Kopf mit Bereichsreitern (echte Routen, aria-current über NavLink).
export function Alarme({ children }: { children: ReactNode }) {
  const { user } = useSitzung()
  const alarme = useAlarme().data
  const offen = alarme?.filter((a) => a.state === 'firing').length
  const reiter: Reiter[] = [
    { to: '/alarme', end: true, text: offen === undefined ? t('alarme.navOffen') : t('alarme.navOffenMit', { n: offen }) },
    { to: '/alarme/verlauf', text: t('alarme.navVerlauf') },
    { to: '/alarme/regeln', text: t('alarme.navRegeln') },
    ...(user?.role === 'admin' ? [{ to: '/alarme/kanaele', text: t('alarme.navKanaele') }] : []),
  ]
  return (
    <>
      <Seitenkopf titel={t('rahmen.alarme')} reiterLabel={t('alarme.navLabel')} reiter={reiter} />
      {children}
    </>
  )
}
