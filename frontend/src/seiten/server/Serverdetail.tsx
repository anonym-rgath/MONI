import { Link, Outlet, useLocation, useParams } from 'react-router'
import { useAlarme, useRegeln, useServerEinzeln, useSnapshot } from '../../api/abfragen'
import { ApiFehler } from '../../api/client'
import { useSitzung } from '../../auth/Sitzung'
import { t, type TextSchluessel } from '../../texte/de'
import { Fehlergrenze } from '../../ui/Fehlergrenze'
import { Hinweis } from '../../ui/Hinweis'
import { Ladezustand } from '../../ui/Ladezustand'
import { Leerzustand } from '../../ui/Leerzustand'
import { fehlertext, Meldung } from '../../ui/Meldungen'
import { Seitenkopf, type Reiter } from '../../ui/Seitenkopf'
import { Statusmarke } from '../../ui/Statusmarke'
import { Zeitraum } from '../../ui/Zeitraum'
import { useTitel } from '../../ui/useTitel'
import { lokal, sekundenSeit, useJetzt, vor } from '../../ui/Zeit'
import { Suspense, useMemo, useState } from 'react'
import { stummBis, zeile } from '../uebersicht/Aufmerksamkeit'
import { brauchtAufmerksamkeit, zustand } from '../uebersicht/dringlichkeit'
import { MARKE } from '../uebersicht/marke'
import { Aktionen } from './Aktionen'
import type { ServerKontext } from './Reiter'
import { BEREICHE, type BereichId } from './verlaufsdaten'

const FARBE = { kritisch: 'text-crit', warnung: 'text-warn' } as const

function Unbekannt() {
  useTitel(t('server.nichtGefunden'))
  return (
    <>
      <h1 tabIndex={-1} className="m-0 text-[1.625rem] leading-tight font-medium">{t('seiten.server')}</h1>
      <Leerzustand text={t('server.nichtGefunden')}><Link to="/" className="text-accent underline underline-offset-3">{t('server.zurUebersicht')}</Link></Leerzustand>
    </>
  )
}

// Ungültige ids (nicht rein numerisch) lösen keine Anfrage aus.
export function Serverdetail() {
  const param = useParams().id ?? ''
  return /^\d{1,9}$/.test(param) ? <Detail id={Number(param)} /> : <Unbekannt />
}

function Detail({ id }: { id: number }) {
  const { user } = useSitzung()
  const jetzt = useJetzt()
  const server = useServerEinzeln(id)
  const snapshot = useSnapshot(id)
  const alarme = useAlarme()
  const regeln = useRegeln()
  const { pathname } = useLocation()
  const [bereich, setBereich] = useState<BereichId>('24h')
  const [meldung, setMeldung] = useState('')
  const s = server.data
  const snap = snapshot.data
  const ms = BEREICHE.find((b) => b.id === bereich)!.ms
  const kontext = useMemo<ServerKontext>(() => ({ id, snapshot: snap, bereich, setBereich, bereichMs: ms }), [id, snap, bereich, ms])
  useTitel(s?.name ?? t('seiten.server'))

  const h1 = <h1 tabIndex={-1} className="m-0 text-[1.625rem] leading-tight font-medium">{s?.name ?? t('seiten.server')}</h1>
  if (!s) {
    const fehlt = server.error instanceof ApiFehler && server.error.status === 404
    return (
      <>
        {h1}
        {server.isPending && <Ladezustand text={t('server.laden')} />}
        {server.isError && (
          <Leerzustand text={fehlt ? t('server.nichtGefunden') : fehlertext(server.error)}>
            <Link to="/" className="text-accent underline underline-offset-3">{t('server.zurUebersicht')}</Link>
          </Leerzustand>
        )}
      </>
    )
  }

  const a = alarme.data ?? []
  const z = zustand(s, a, jetzt)
  const marke = MARKE[z]
  const problem = s.enabled && brauchtAufmerksamkeit(s, a) ? zeile(s, a, regeln.data ?? [], jetzt) : null
  const sicherheit = s.is_local ? t('karte.managerLokal')
    : s.security === 'mtls' ? (s.cert_not_after ? t('server.mtlsBis', { datum: lokal(Date.parse(s.cert_not_after), jetzt) }) : t('server.mtls'))
    : s.security === 'token' ? t('server.token') : null
  const meta = [
    s.agent_version ? t('server.agent', { version: s.agent_version }) : null,
    sicherheit,
    s.url,
    s.last_seen ? t('karte.zuletzt', { vor: vor(sekundenSeit(Date.parse(s.last_seen), jetzt)) }) : t('karte.nieGesehen'),
    stummBis(s, jetzt),
  ].filter(Boolean).join(' · ')

  const anzahl = snap?.containers?.length ?? 0
  const reiter: Reiter[] = [
    { to: `/server/${id}`, text: t('server.ueberblick'), end: true },
    { to: `/server/${id}/container`, text: t('server.container'), zusatz: anzahl > 0 ? String(anzahl) : undefined },
    { to: `/server/${id}/dateisysteme`, text: t('server.dateisysteme') },
    { to: `/server/${id}/netzwerk`, text: t('server.netzwerk') },
    { to: `/server/${id}/alarme`, text: t('rahmen.alarme') },
  ]

  const zeitraumSichtbar = !/\/(dateisysteme|alarme)\/?$/.test(pathname) // dort ohne Wirkung
  const admin = user?.role === 'admin'
  return (
    <>
      <Seitenkopf
        titel={<span className="flex flex-wrap items-center gap-3">{s.name}<Statusmarke ton={marke.ton}>{t(marke.text)}</Statusmarke></span>}
        brotkrumen={[{ text: t('rahmen.uebersicht'), to: '/' }, { text: s.name }]}
        aktionen={(zeitraumSichtbar || admin) && (
          <>
            {zeitraumSichtbar && (
              <Zeitraum label={t('server.zeitraum')} wert={bereich} onWahl={setBereich}
                optionen={BEREICHE.map((b) => ({ id: b.id, text: t(`server.z${b.id}` as TextSchluessel) }))} />
            )}
            {admin && <Aktionen server={s} stumm={Boolean(stummBis(s, jetzt))} onMeldung={setMeldung} />}
          </>
        )}
        unter={(
          <>
            <p className="m-0">
              {problem ? <><span className={`font-medium ${FARBE[problem.schwere]}`}>{t(problem.schwere === 'kritisch' ? 'uebersicht.schwereKritisch' : 'uebersicht.schwereWarnung')}:</span> {problem.text}</>
                : s.enabled ? t('server.keineProbleme') : t('server.ausgeschaltet')}
            </p>
            <p className="m-0 text-sm text-muted">{meta}</p>
          </>
        )}
        reiter={reiter}
        reiterLabel={t('server.reiterLabel')}
      />
      <Meldung text={meldung} />
      {server.isError && <Hinweis art="fehler">{t('uebersicht.managerFehler')}</Hinweis>}{/* alte Daten bleiben stehen, wie in der Übersicht */}
      {s.last_error && !problem?.text.includes(s.last_error) && <Hinweis art="fehler">{s.last_error}</Hinweis>}{/* steht der Fehler schon in der Problemzeile, nicht doppelt */}
      {s.last_error && s.security === 'mtls' && (
        <Hinweis>{t('server.pairVor')}<code className="num">{t('server.pairBefehl')}</code>{t('server.pairNach')}</Hinweis>
      )}
      {/* ein werfender Reiter lässt Kopf und Reiter stehen; der Reiterwechsel setzt die Grenze zurück */}
      <Fehlergrenze key={pathname}>
        <Suspense fallback={<Ladezustand text={t('server.laden')} />}><Outlet context={kontext} /></Suspense>
      </Fehlergrenze>
    </>
  )
}
