import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import { AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { verlaufOptionen } from '../../api/abfragen'
import type { Server } from '../../api/typen'
import { t } from '../../texte/de'
import { formatWert } from '../../texte/metriken'
import { Zeitraum } from '../../ui/Zeitraum'
import { ACHSE, FARBEN, Flaechen, InfoBox, muster } from '../server/diagrammteile'
import { punkteDerSerie, zeitFormat, zusammenfuehren, type Linie } from '../server/verlaufsdaten'
import { CPU_METRIK } from './Minikurve'

export const MAX_LINIEN = 8
const MESSWERTE = {
  cpu: { metrik: CPU_METRIK, titel: 'uebersicht.diagrammTitel', text: 'karte.cpu' },
  ram: { metrik: 'moni_host_memory_usage_percent', titel: 'uebersicht.diagrammTitelRam', text: 'karte.ram' },
} as const
type MesswertId = keyof typeof MESSWERTE
const HOEHE = 240

// server kommt schon nach Dringlichkeit sortiert; gezeichnet werden nur die ersten MAX_LINIEN.
export function Lastdiagramm({ server, bereichMs, zeitraumText }: { server: Server[]; bereichMs: number; zeitraumText: string }) {
  const [messwert, setMesswert] = useState<MesswertId>('cpu')
  const { metrik, titel: titelSchluessel } = MESSWERTE[messwert]
  const titel = t(titelSchluessel)
  const fmt = (w: number) => formatWert(metrik, w)
  const gezeigt = server.slice(0, MAX_LINIEN)
  const abfragen = useQueries({ queries: gezeigt.map((s) => verlaufOptionen(s.id, metrik, undefined, bereichMs)) })
  const linien: Linie[] = gezeigt.map((s, i) => ({ name: s.name, punkte: punkteDerSerie(abfragen[i]?.data?.series[0]?.points ?? []) })).filter((l) => l.punkte.length > 0)
  const daten = zusammenfuehren(linien)
  const laedt = abfragen.some((q) => q.isPending)
  const rest = server.length - gezeigt.length
  const zeit = zeitFormat(bereichMs, daten)
  const unter = t('uebersicht.diagrammUnter', { zeitraum: zeitraumText })
  return (
    <section aria-labelledby="last-h" className="flex min-w-0 flex-col gap-3 karte p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h2 id="last-h" className="m-0 text-[1.0625rem] font-medium">{titel}</h2>
          <p className="m-0 text-[13px] text-muted">{unter}</p>
        </div>
        <Zeitraum label={t('uebersicht.messwert')} wert={messwert} onWahl={setMesswert}
          optionen={(Object.keys(MESSWERTE) as MesswertId[]).map((id) => ({ id, text: t(MESSWERTE[id].text) }))} />
      </div>
      {linien.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted">
          <ul aria-label={t('uebersicht.legende')} className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
            {linien.map((l, i) => (
              <li key={i} className="flex items-center gap-2">
                <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke={FARBEN[i % FARBEN.length]} strokeWidth="2" strokeDasharray={muster(i)} /></svg>
                {l.name}{' '}<span className="num text-text">{fmt(l.punkte.at(-1)!.avg)}</span>
              </li>
            ))}
          </ul>
          {rest > 0 && <p className="m-0">{t('uebersicht.weitereServer', { n: rest })}</p>}
        </div>
      )}
      {laedt && linien.length === 0 && <p className="m-0 text-sm text-muted">{t('server.verlaufLaedt')}</p>}
      {!laedt && linien.length === 0 && <p className="m-0 text-sm text-muted">{t('server.keineVerlaufsdaten')}</p>}
      {linien.length > 0 && (
        <div role="img" aria-label={`${titel}, ${unter}`}>
          <ResponsiveContainer width="100%" height={HOEHE} initialDimension={{ width: 600, height: HOEHE }}>
            <AreaChart data={daten} accessibilityLayer={false} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" vertical={false} />
              <XAxis {...ACHSE} dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => zeit.format(v)} />
              <YAxis {...ACHSE} width={56} domain={[0, 100]} tickFormatter={fmt} />
              <Tooltip content={<InfoBox format={(w) => fmt(w)} />} cursor={{ stroke: 'var(--text)', strokeOpacity: 0.18 }} />
              <Flaechen linien={linien} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
