import { LIVE_MS } from '../../api/abfragen'
import type { Alarm, Server } from '../../api/typen'
import { t } from '../../texte/en'
import { formatWert } from '../../texte/metriken'
import { sekundenSeit, vor } from '../../ui/Zeit'
import { brauchtAufmerksamkeit } from './dringlichkeit'

function Kennzahl({ label, wert, unter }: { label: string; wert: string; unter: string }) {
  return (
    <div className="flex flex-col gap-1 karte px-5 py-4">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="num m-0 text-[28px] leading-tight font-medium">{wert}</dd>
      <dd className="m-0 text-[13px] text-muted">{unter}</dd>
    </div>
  )
}

// aktualisiert: Zeitpunkt des letzten Abrufs der Serverliste (ms), 0 solange keiner erfolgt ist.
export function Kennzahlleiste({ server, alarme, jetzt, aktualisiert }: { server: Server[]; alarme: Alarm[]; jetzt: number; aktualisiert: number }) {
  const probleme = server.filter((s) => brauchtAufmerksamkeit(s, alarme)).length
  const offen = alarme.filter((a) => a.state === 'firing')
  const kritisch = offen.filter((a) => a.severity === 'critical').length
  const mitDaten = server.filter((s) => s.summary?.containers_running != null && s.summary.containers_total != null)
  const laufen = mitDaten.reduce((n, s) => n + s.summary!.containers_running!, 0)
  const gesamt = mitDaten.reduce((n, s) => n + s.summary!.containers_total!, 0)
  const netz = server.flatMap((s) => s.summary?.network_bytes_per_second ?? [])
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4" aria-label={t('uebersicht.kennlinien')}>
      <Kennzahl label={t('uebersicht.kennServer')} wert={String(server.length)}
        unter={probleme === 0 ? t('uebersicht.alleErreichbar') : t(probleme === 1 ? 'uebersicht.brauchtAufmerksamkeit' : 'uebersicht.brauchenAufmerksamkeit', { n: probleme })} />
      <Kennzahl label={t('uebersicht.kennAlarme')} wert={String(offen.length)}
        unter={kritisch > 0 ? t('uebersicht.alarmeKritisch', { n: kritisch }) : t('uebersicht.alarmeRuhig')} />
      <Kennzahl label={t('uebersicht.kennContainer')} wert={mitDaten.length > 0 ? `${laufen}/${gesamt}` : t('karte.keineDaten')} unter={t('uebersicht.containerLaufen')} />
      <Kennzahl label={t('uebersicht.kennNetz')} wert={netz.length > 0 ? `${formatWert('moni_network_receive_bytes', netz.reduce((a, b) => a + b, 0))}/s` : t('karte.keineDaten')} unter={t('uebersicht.kennNetzUnter')} />
      <Kennzahl label={t('uebersicht.kennAktuell')} wert={aktualisiert > 0 ? vor(sekundenSeit(aktualisiert, jetzt)) : t('karte.keineDaten')} unter={t('uebersicht.kennAktuellUnter', { n: LIVE_MS / 1000 })} />
    </dl>
  )
}
