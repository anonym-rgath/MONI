import { Link, useOutletContext } from 'react-router'
import { useAlarme, useAlarmVerlauf, useRegeln } from '../../api/abfragen'
import type { Snapshot } from '../../api/typen'
import { t } from '../../texte/de'
import { formatWert, labelText } from '../../texte/metriken'
import { Hinweis } from '../../ui/Hinweis'
import { Ladezustand } from '../../ui/Ladezustand'
import { Knopf } from '../../ui/Knopf'
import { Leerzustand } from '../../ui/Leerzustand'
import { Tabelle, Zeilenkopf, Zelle } from '../../ui/Tabelle'
import { dauer, lokal, sekundenSeit, useJetzt } from '../../ui/Zeit'
import { offeneAlarme } from '../uebersicht/dringlichkeit'
import { EREIGNIS } from '../alarme/Verlauf'
import { Container } from './Container'
import { Dateisysteme } from './Dateisysteme'
import { Kennzahlen } from './Kennzahlen'
import { Netzwerk } from './Netzwerk'
import { Verlauf } from './Verlauf'
import type { BereichId } from './verlaufsdaten'

export interface ServerKontext { id: number; snapshot: Snapshot | undefined; bereich: BereichId; setBereich: (b: BereichId) => void; bereichMs: number }
export const useServerKontext = () => useOutletContext<ServerKontext>()

export function Ueberblick() {
  const k = useServerKontext()
  return (
    <>
      <Kennzahlen snapshot={k.snapshot} />
      <Verlauf serverId={k.id} snapshot={k.snapshot} bereich={k.bereich} />
      <Container serverId={k.id} snapshot={k.snapshot} bereichMs={k.bereichMs} vorschau={5} />
    </>
  )
}

export function ContainerReiter() {
  const k = useServerKontext()
  // im Überblick nennt die Verlauf-Überschrift den Zeitraum schon
  return <Container serverId={k.id} snapshot={k.snapshot} bereichMs={k.bereichMs} zeitraum={t('server.verlauf', { zeitraum: t(`server.l${k.bereich}`) })} />
}

export function DateisystemeReiter() {
  return <Dateisysteme snapshot={useServerKontext().snapshot} />
}

export function NetzwerkReiter() {
  const k = useServerKontext()
  return (
    <>
      <Verlauf nurNetzwerk serverId={k.id} snapshot={k.snapshot} bereich={k.bereich} />
      <Netzwerk serverId={k.id} snapshot={k.snapshot} />
    </>
  )
}

const FARBE = { critical: 'text-crit', warning: 'text-warn' } as const

export function AlarmeReiter() {
  const { id } = useServerKontext()
  const jetzt = useJetzt()
  const alarme = useAlarme()
  const regeln = useRegeln().data ?? []
  const verlauf = useAlarmVerlauf(id)
  const offen = offeneAlarme(id, alarme.data ?? [])
  const eintraege = verlauf.data?.pages.flatMap((p) => p.entries) ?? []
  const metrik = (ruleId: number) => regeln.find((r) => r.id === ruleId)?.metric ?? ''
  const schwere = (s: 'critical' | 'warning' | null) => (s ? t(s === 'critical' ? 'alarme.kritisch' : 'alarme.warnung') : t('alarme.ohneSchwere'))
  return (
    <>
      {(alarme.isError || verlauf.isError) && <Hinweis art="fehler">{t('alarme.fehler')}</Hinweis>}
      {alarme.isPending && <Ladezustand text={t('alarme.laden')} />}
      {alarme.data && (offen.length === 0 ? <Leerzustand text={t('alarme.keine')} /> : (
        <Tabelle id="server-offen-h" titel={offen.length === 1 ? t('alarme.offenEins') : t('alarme.offenMehr', { n: offen.length })}
          kopf={[t('alarme.spSchwere'), t('alarme.spRegel'), t('alarme.spWert'), t('alarme.spDetails')]}>
          {offen.map((a) => (
            <tr key={`${a.rule.id}-${JSON.stringify(a.labels)}`} className="border-b border-border last:border-0">
              <td className={`px-4 py-2.5 font-medium ${FARBE[a.severity]}`}>{schwere(a.severity)}</td>
              <Zeilenkopf>{a.rule.name}</Zeilenkopf>
              <Zelle num>{formatWert(metrik(a.rule.id), a.value)}</Zelle>
              <Zelle>{[labelText(a.labels), a.since ? t('uebersicht.seit', { dauer: dauer(sekundenSeit(Date.parse(a.since), jetzt)) }) : ''].filter(Boolean).join(' · ')}</Zelle>
            </tr>
          ))}
        </Tabelle>
      ))}
      {verlauf.isPending && <Ladezustand text={t('alarme.verlaufLaden')} />}
      {verlauf.data && (eintraege.length === 0 ? <Leerzustand text={t('alarme.verlaufLeer')} /> : (
        <Tabelle id="server-verlauf-h" titel={t('alarme.verlauf')} kopf={[t('alarme.spZeit'), t('alarme.spEreignis'), t('alarme.spSchwere'), t('alarme.spRegel'), t('alarme.spWert'), t('alarme.spGrund')]}>
          {eintraege.map((e) => (
            <tr key={e.id} className="border-b border-border last:border-0">
              <Zelle num>{e.ts ? lokal(Date.parse(e.ts), jetzt) : t('alarme.ohneSchwere')}</Zelle>
              <Zeilenkopf>{EREIGNIS[e.event] ? t(EREIGNIS[e.event]!) : e.event}</Zeilenkopf>
              <td className={`px-4 py-2.5 font-medium ${e.severity ? FARBE[e.severity] : 'text-muted'}`}>{schwere(e.severity)}</td>
              <Zelle>{e.rule_name}</Zelle>
              <Zelle num>{e.value == null ? t('alarme.ohneSchwere') : formatWert(metrik(e.rule_id), e.value)}</Zelle>
              <Zelle>{[labelText(e.labels), e.reason].filter(Boolean).join(' · ')}</Zelle>
            </tr>
          ))}
        </Tabelle>
      ))}
      {verlauf.hasNextPage && (
        <div>
          <Knopf disabled={verlauf.isFetchingNextPage} onClick={() => void verlauf.fetchNextPage()}>
            {verlauf.isFetchingNextPage ? t('alarme.aelterLaden') : t('alarme.aeltere')}
          </Knopf>
        </div>
      )}
      <p className="m-0"><Link to="/alarme" className="text-accent underline underline-offset-3">{t('server.alleAlarme')}</Link></p>
    </>
  )
}
