import { useQueries } from '@tanstack/react-query'
import { AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useRegeln, verlaufOptionen } from '../../api/abfragen'
import type { Regel } from '../../api/typen'
import { t } from '../../texte/en'
import { labelText } from '../../texte/metriken'
import { Hinweis } from '../../ui/Hinweis'
import { fehlertext } from '../../ui/Meldungen'
import { ACHSE, FARBEN, Flaechen, InfoBox, muster } from './diagrammteile'
import { type Linie, mittel, punkteDerSerie, rateDerSerie, spitze, zeitFormat, zusammenfuehren } from './verlaufsdaten'

export interface Reihe {
  metric: string
  label?: string // "key:value" wie in der API
  name: string
  zaehler?: boolean // kumulativ: im Diagramm als Rate je Sekunde
  format: (wert: number) => string
}

const HOEHE = 220

// Eigene Legende statt der von Recharts: Farbe und Strichmuster wie die Linie, nicht nur Farbe (D11).
function Legende({ namen }: { namen: string[] }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm text-muted">
      {namen.map((n, i) => (
        <li key={i} className="flex items-center gap-2">
          <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke={FARBEN[i % FARBEN.length]} strokeWidth="2" strokeDasharray={muster(i)} /></svg>
          {n}
        </li>
      ))}
    </ul>
  )
}

// Schwelle aus der aktiven Regel (nur func "value", obere Schwelle), die für diesen Server und diese Reihe gilt:
// label_filter muss zu den Labels der Reihe passen. Server-Regel vor globaler; Warnung vor kritisch.
function schwelle(regeln: Regel[] | undefined, metric: string, serverId: number, labels: Record<string, string>): { wert: number; art: 'server.schwelleWarn' | 'server.schwelleKrit' } | null {
  const passend = (regeln ?? []).filter((r) => r.enabled && r.func === 'value' && r.metric === metric && (r.server_id === null || r.server_id === serverId)
    && (r.op === '>' || r.op === '>=') && Object.entries(r.label_filter).every(([k, v]) => labels[k] === v))
  const r = passend.find((x) => x.server_id === serverId) ?? passend[0]
  if (!r) return null
  if (r.warning !== null) return { wert: r.warning, art: 'server.schwelleWarn' }
  return r.critical !== null ? { wert: r.critical, art: 'server.schwelleKrit' } : null
}

const parseLabel = (l: string | undefined): Record<string, string> => { const [k, ...v] = (l ?? '').split(':'); return k ? { [k]: v.join(':') } : {} }

// optional: ohne Daten im Zeitraum entfällt das Diagramm ganz (z. B. Temperatur ohne Sensor) statt einer leeren Kachel
export function Diagramm({ serverId, titel, reihen, bereichMs, optional = false }: { serverId: number; titel: string; reihen: Reihe[]; bereichMs: number; optional?: boolean }) {
  const regeln = useRegeln()
  const abfragen = useQueries({ queries: reihen.map((r) => verlaufOptionen(serverId, r.metric, r.label, bereichMs)) })
  const fehler = abfragen.find((q) => q.error)?.error
  const laedt = abfragen.some((q) => q.isPending) && !fehler

  const linien: (Linie & { format: Reihe['format']; labels: Record<string, string> })[] = abfragen.flatMap((q, i) => {
    const r = reihen[i]!
    const serien = q.data?.series ?? []
    return serien.map((s) => {
      const punkte = punkteDerSerie(s.points)
      return { name: serien.length > 1 ? (s.labels.zone ?? labelText(s.labels)) : r.name, punkte: r.zaehler ? rateDerSerie(punkte) : punkte, format: r.format, labels: { ...parseLabel(r.label), ...s.labels } }
    })
  }).filter((l) => l.punkte.length > 0)
  const regel = linien[0] ? schwelle(regeln.data, reihen[0]!.metric, serverId, linien[0].labels) : null
  const grenze = regel?.wert ?? null
  const fmt = reihen[0]!.format

  const benannt = reihen.length > 1 || linien.length > 1
  const teile = linien.map((l) => t(benannt ? 'server.dsName' : 'server.ds', { name: l.name, avg: l.format(mittel(l.punkte)), max: l.format(spitze(l.punkte)) }))
  if (grenze !== null && linien.length > 0) {
    teile.push(t(Math.max(...linien.map((l) => spitze(l.punkte))) >= grenze ? 'server.schwelleUeber' : 'server.schwelleUnter', { art: t(regel!.art), wert: fmt(grenze) }))
  }
  const zusammenfassung = teile.join('; ')
  const daten = zusammenfuehren(linien)
  const zeit = zeitFormat(bereichMs, daten)
  const letzter = linien[0]?.punkte.at(-1)
  if (optional && !laedt && !fehler && linien.length === 0) return null

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-3 karte p-4">
      <figcaption className="flex flex-col gap-1">
        <h3 className="m-0 text-sm font-medium text-muted">{titel}</h3>
        {fehler && <Hinweis art="fehler">{fehlertext(fehler)}</Hinweis>}
        {laedt && <p className="m-0 text-sm text-muted">{t('server.verlaufLaedt')}</p>}
        {!laedt && (zusammenfassung || !fehler) && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {letzter && <p className="num m-0 text-[28px] leading-tight font-medium">{benannt && <span className="mr-2 text-sm font-normal text-muted">{linien[0]!.name}</span>}{linien[0]!.format(letzter.avg)}</p>}
            <p className="num m-0 text-sm text-muted">{zusammenfassung || t('server.keineVerlaufsdaten')}</p>
          </div>
        )}
      </figcaption>
      {linien.length > 0 && (
        <div role="img" aria-label={`${titel}. ${zusammenfassung}`}>
          <ResponsiveContainer width="100%" height={HOEHE} initialDimension={{ width: 600, height: HOEHE }}>
            <AreaChart data={daten} accessibilityLayer={false} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="2 4" vertical={false} />
              <XAxis {...ACHSE} dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => zeit.format(v)} />
              <YAxis {...ACHSE} width={80} domain={[0, (m: number) => Math.max(m, grenze ?? 0)]} tickFormatter={(v: number) => fmt(v)} />
              <Tooltip content={<InfoBox format={(w, i) => linien[i]!.format(w)} />} cursor={{ stroke: 'var(--text)', strokeOpacity: 0.18 }} />
              {grenze !== null && (
                <ReferenceLine y={grenze} stroke="var(--warn)" strokeDasharray="2 4" strokeWidth={2} label={{ value: t('server.schwelleLinie', { art: t(regel!.art), wert: fmt(grenze) }), position: 'insideTopRight', fill: 'var(--warn)', fontSize: 12 }} />
              )}
              <Flaechen linien={linien} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      {linien.length > 1 && <Legende namen={linien.map((l) => l.name)} />}
    </figure>
  )
}
