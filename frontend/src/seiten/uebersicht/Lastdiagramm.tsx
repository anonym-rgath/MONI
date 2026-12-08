import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import { AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { CPU_METRIK, verlaufOptionen } from '../../api/abfragen'
import type { Server } from '../../api/typen'
import { t } from '../../texte/de'
import { formatWert } from '../../texte/metriken'
import { Zeitraum } from '../../ui/Zeitraum'
import { ACHSE, FARBEN, Flaechen, InfoBox, muster } from '../server/diagrammteile'
import { kombiniere, punkteDerSerie, rateDerSerie, zeitFormat, zusammenfuehren, type Linie } from '../server/verlaufsdaten'

export const MAX_LINIEN = 8
// art: wie die Serien eines Servers zusammenfallen; netz: kumulative Zähler, gezeichnet als Rate.
const MESSWERTE = {
  cpu: { metriken: [CPU_METRIK], titel: 'uebersicht.diagrammTitel', text: 'karte.cpu', art: 'max', netz: false },
  ram: { metriken: ['moni_host_memory_usage_percent'], titel: 'uebersicht.diagrammTitelRam', text: 'karte.ram', art: 'max', netz: false },
  speicher: { metriken: ['moni_filesystem_usage_percent'], titel: 'uebersicht.diagrammTitelSpeicher', text: 'karte.speicher', art: 'max', netz: false },
  netz: { metriken: ['moni_network_receive_bytes', 'moni_network_transmit_bytes'], titel: 'uebersicht.diagrammTitelNetz', text: 'karte.netzwerk', art: 'summe', netz: true },
} as const
type MesswertId = keyof typeof MESSWERTE
const HOEHE = 240

// server kommt schon nach Dringlichkeit sortiert; gezeichnet werden nur die ersten MAX_LINIEN.
export function Lastdiagramm({ server, bereichMs, zeitraumText }: { server: Server[]; bereichMs: number; zeitraumText: string }) {
  const [messwert, setMesswert] = useState<MesswertId>('cpu')
  const { metriken, titel: titelSchluessel, art, netz } = MESSWERTE[messwert]
  const titel = t(titelSchluessel)
  const fmt = (w: number) => (netz ? `${formatWert(metriken[0], w)}/s` : formatWert(metriken[0], w))
  const gezeigt = server.slice(0, MAX_LINIEN)
  const abfragen = useQueries({ queries: gezeigt.flatMap((s) => metriken.map((m) => verlaufOptionen(s.id, m, undefined, bereichMs))) })
  // shortcut: summiert alle Schnittstellen, Bond/VLAN/Tunnel zählen doppelt; bei Bedarf nur hauptInterface je Server
  const linien: Linie[] = gezeigt.map((s, i) => ({ name: s.name, punkte: kombiniere(metriken.flatMap((_, j) => (abfragen[i * metriken.length + j]?.data?.series ?? []).map((r) => { const p = punkteDerSerie(r.points); return netz ? rateDerSerie(p) : p })), art) })).filter((l) => l.punkte.length > 0)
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
              <YAxis {...ACHSE} width={netz ? 80 : 56} domain={netz ? [0, 'auto'] : [0, 100]} tickFormatter={fmt} />
              <Tooltip content={<InfoBox format={(w) => fmt(w)} />} cursor={{ stroke: 'var(--text)', strokeOpacity: 0.18 }} />
              <Flaechen linien={linien} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
