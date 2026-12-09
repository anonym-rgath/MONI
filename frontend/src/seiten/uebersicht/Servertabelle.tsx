import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Alarm, Server } from '../../api/typen'
import { t } from '../../texte/en'
import { FUELLUNG } from '../../ui/Balken'
import { Statusmarke } from '../../ui/Statusmarke'
import { Tabelle, Zeilenkopf, Zelle } from '../../ui/Tabelle'
import { sekundenSeit, vor } from '../../ui/Zeit'
import { stummBis } from './Aufmerksamkeit'
import { brauchtAufmerksamkeit, sortiere, zustand } from './dringlichkeit'
import { art, MARKE } from './marke'
import { Minikurve } from './Minikurve'

// D12 Paket 5: Standardregeln für CPU, RAM, Speicher (Prozent) und Temperatur (°C)
const PROZENT = { warn: 75, crit: 85 }
const TEMPERATUR = { warn: 65, crit: 75 }
const ZAHL = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

// balken: schmaler Balken (0–100 %) in der Stufenfarbe wie ui/Balken; children: weitere Zierde (Mini-Kurve). Beides aria-hidden, die Zahl bleibt Text.
function Messwert({ wert, einheit, grenzen, ort, balken = false, children }: { wert: number | null | undefined; einheit: string; grenzen: { warn: number; crit: number }; ort?: string; balken?: boolean; children?: ReactNode }) {
  if (typeof wert !== 'number' || !Number.isFinite(wert)) return <Zelle><span className="text-muted">{t('karte.keineDaten')}</span></Zelle>
  const stufe = wert >= grenzen.crit ? 'crit' : wert >= grenzen.warn ? 'warn' : 'ok'
  const wort = stufe === 'crit' ? ` ${t('karte.wortKritisch')}` : stufe === 'warn' ? ` ${t('karte.wortWarnung')}` : ''
  return (
    <Zelle num>
      <span className="inline-flex items-center gap-2.5">
        {children}
        {balken && (
          <span aria-hidden="true" className="h-1.5 w-12 shrink-0 overflow-hidden rounded-[3px] bg-track">
            <span className={`block h-full ${FUELLUNG[stufe]}`} style={{ width: `${Math.min(100, Math.max(0, wert))}%` }} />
          </span>
        )}
        <span title={ort} className={stufe === 'crit' ? 'text-crit' : stufe === 'warn' ? 'text-warn' : ''}>{`${ZAHL.format(wert)} ${einheit}${wort}`}</span>
        {ort && <span className="sr-only">{` ${t('karte.ort', { ort })}`}</span>}
      </span>
    </Zelle>
  )
}

const FILTER = 'min-h-11 cursor-pointer rounded-lg border border-control px-3 text-sm aria-pressed:bg-surface-2 aria-pressed:font-medium'

export function Servertabelle({ server, alarme, jetzt, bereichMs }: { server: Server[]; alarme: Alarm[]; jetzt: number; bereichMs: number }) {
  const [nurProbleme, setNurProbleme] = useState(false)
  const sortiert = sortiere(server, alarme, jetzt)
  const probleme = sortiert.filter((s) => brauchtAufmerksamkeit(s, alarme))
  const zeilen = nurProbleme ? probleme : sortiert
  const kopf = [t('uebersicht.spName'), t('uebersicht.spStatus'), t('karte.cpu'), t('karte.ram'), t('karte.speicher'), t('karte.temperatur'), t('uebersicht.kennContainer'), t('uebersicht.spZuletzt')]
  const filter = (
    <div role="group" aria-label={t('uebersicht.filter')} className="flex flex-wrap gap-1">
      <button type="button" aria-pressed={!nurProbleme} onClick={() => setNurProbleme(false)} className={FILTER}>{t('uebersicht.filterAlle', { n: sortiert.length })}</button>
      <button type="button" aria-pressed={nurProbleme} onClick={() => setNurProbleme(true)} className={FILTER}>{t('uebersicht.filterProbleme', { n: probleme.length })}</button>
    </div>
  )
  return (
    <Tabelle id="server-h" titel={t('uebersicht.serverListe')} kopf={kopf} aktion={filter}>
      {zeilen.map((s) => {
        const z = zustand(s, alarme, jetzt)
        const m = MARKE[z]
        const sm = s.summary
        const stumm = stummBis(s, jetzt)
        const zuletzt = z === 'deaktiviert' ? t('karte.aus')
          : stumm ?? (s.last_seen ? vor(sekundenSeit(Date.parse(s.last_seen), jetzt)) : t('karte.nieGesehen'))
        const container = sm?.containers_running != null && sm.containers_total != null ? `${sm.containers_running}/${sm.containers_total}` : null
        return (
          <tr key={s.id} className="border-b border-border last:border-b-0">
            <Zeilenkopf>
              <Link to={`/server/${s.id}`} className="flex min-h-11 flex-col justify-center">
                <span>{s.name}</span>{' '}
                <span className="text-[13px] font-normal text-muted">{t(art(s))}</span>
              </Link>
            </Zeilenkopf>
            <Zelle><Statusmarke ton={m.ton}>{t(m.text)}</Statusmarke></Zelle>
            <Messwert wert={sm?.cpu_percent} einheit="%" grenzen={PROZENT}><Minikurve serverId={s.id} bereichMs={bereichMs} /></Messwert>
            <Messwert wert={sm?.memory_percent} einheit="%" grenzen={PROZENT} balken />
            <Messwert wert={sm?.filesystem_max?.percent} einheit="%" grenzen={PROZENT} ort={sm?.filesystem_max?.mountpoint} balken />
            <Messwert wert={sm?.temperature_max_c} einheit="°C" grenzen={TEMPERATUR} />
            <Zelle num>{container ?? <span className="text-muted">{t('karte.keineDaten')}</span>}</Zelle>
            <Zelle><span className="text-muted">{zuletzt}</span></Zelle>
          </tr>
        )
      })}
    </Tabelle>
  )
}
