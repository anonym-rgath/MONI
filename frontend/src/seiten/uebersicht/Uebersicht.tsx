import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { useAlarme, useRegeln, useServer } from '../../api/abfragen'
import { useSitzung } from '../../auth/Sitzung'
import { t, type TextSchluessel } from '../../texte/de'
import { Hinweis } from '../../ui/Hinweis'
import { Ladezustand } from '../../ui/Ladezustand'
import { Leerzustand } from '../../ui/Leerzustand'
import { Seitenkopf } from '../../ui/Seitenkopf'
import { useTitel } from '../../ui/useTitel'
import { sekundenSeit, useJetzt, vor } from '../../ui/Zeit'
import { Zeitraum } from '../../ui/Zeitraum'
import { BEREICHE, type BereichId } from '../server/verlaufsdaten'
import { Aufmerksamkeit } from './Aufmerksamkeit'
import { brauchtAufmerksamkeit, sortiere } from './dringlichkeit'
import { Kennzahlleiste } from './Kennzahlleiste'
import { Servertabelle } from './Servertabelle'

// Recharts steckt nur im Diagramm; es lädt erst bei Bedarf, damit der Hauptteil klein bleibt.
const Lastdiagramm = lazy(() => import('./Lastdiagramm').then((m) => ({ default: m.Lastdiagramm })))

const KOPPELN = 'inline-flex min-h-11.5 items-center rounded-lg bg-accent px-4 font-medium text-on-accent'
const Koppeln = () => <Link to="/verwaltung/server?koppeln=1" className={KOPPELN}>{t('uebersicht.koppeln')}</Link>

export function Uebersicht() {
  useTitel(t('rahmen.uebersicht'))
  const { user } = useSitzung()
  const jetzt = useJetzt()
  const servers = useServer()
  const alarme = useAlarme()
  const regeln = useRegeln()
  const [bereich, setBereich] = useState<BereichId>('24h')
  const admin = user?.role === 'admin'
  const liste = servers.data
  const fehler = servers.isError || alarme.isError
  const a = alarme.data ?? []
  const sortiert = liste ? sortiere(liste, a, jetzt) : []
  const probleme = sortiert.filter((s) => brauchtAufmerksamkeit(s, a))
  const uebrige = sortiert.filter((s) => !brauchtAufmerksamkeit(s, a))
  const ms = BEREICHE.find((b) => b.id === bereich)!.ms

  return (
    <>
      <Seitenkopf
        titel={t('rahmen.uebersicht')}
        unter={liste && servers.dataUpdatedAt > 0 && (
          <p className="m-0 text-muted">{t('uebersicht.kopf', { n: liste.length, vor: vor(sekundenSeit(servers.dataUpdatedAt, jetzt)) })}</p>
        )}
        aktionen={<>
          <Zeitraum label={t('server.zeitraum')} wert={bereich} onWahl={setBereich}
            optionen={BEREICHE.map((b) => ({ id: b.id, text: t(`server.z${b.id}` as TextSchluessel) }))} />
          {admin && <Koppeln />}
        </>}
      />

      {fehler && <Hinweis art="fehler">{t('uebersicht.managerFehler')}</Hinweis>}
      {servers.isPending && <Ladezustand />}
      {liste?.length === 0 && <Leerzustand text={t('uebersicht.leer')}>{admin && <Koppeln />}</Leerzustand>}
      {liste && liste.length > 0 && (
        <div className={`flex flex-col gap-6 ${fehler ? 'opacity-60' : ''}`}>
          <Kennzahlleiste server={liste} alarme={a} jetzt={jetzt} aktualisiert={servers.dataUpdatedAt} />
          <Suspense fallback={<Ladezustand />}>
            <Lastdiagramm server={sortiert} bereichMs={ms} zeitraumText={t(`server.l${bereich}` as TextSchluessel)} />
          </Suspense>
          <Aufmerksamkeit probleme={probleme} uebrige={uebrige} alarme={a} regeln={regeln.data ?? []} jetzt={jetzt} />
          <Servertabelle server={liste} alarme={a} jetzt={jetzt} bereichMs={ms} />
        </div>
      )}
    </>
  )
}
