import { useQueries } from '@tanstack/react-query'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { verlaufOptionen } from '../../api/abfragen'
import type { Server } from '../../api/typen'
import { t } from '../../texte/de'
import { formatWert } from '../../texte/metriken'
import { punkteDerSerie, zusammenfuehren, type Linie } from '../server/verlaufsdaten'

export const MAX_LINIEN = 8
const METRIK = 'moni_host_cpu_usage_percent'
// Erste Linie Akzent, weitere neutrale Stufen mit Strichmuster (D11): nie nur Farbe als Unterscheidung.
const FARBEN = ['var(--accent)', 'var(--text)', 'var(--muted)', 'var(--text)', 'var(--muted)', 'var(--text)', 'var(--muted)', 'var(--text)']
const MUSTER = [undefined, '6 4', '6 4', '2 3', '2 3', '10 4 2 4', '10 4 2 4', '1 4']
const HOEHE = 240
const fmt = (w: number) => formatWert(METRIK, w)

// server kommt schon nach Dringlichkeit sortiert; gezeichnet werden nur die ersten MAX_LINIEN.
export function Lastdiagramm({ server, bereichMs, zeitraumText }: { server: Server[]; bereichMs: number; zeitraumText: string }) {
  const gezeigt = server.slice(0, MAX_LINIEN)
  const abfragen = useQueries({ queries: gezeigt.map((s) => verlaufOptionen(s.id, METRIK, undefined, bereichMs)) })
  const linien: Linie[] = gezeigt.map((s, i) => ({ name: s.name, punkte: punkteDerSerie(abfragen[i]?.data?.series[0]?.points ?? []) })).filter((l) => l.punkte.length > 0)
  const daten = zusammenfuehren(linien)
  const laedt = abfragen.some((q) => q.isPending)
  const rest = server.length - gezeigt.length
  const zeit = new Intl.DateTimeFormat('de-DE', bereichMs > 86_400_000 ? { dateStyle: 'short' } : { timeStyle: 'short' })
  return (
    <section aria-labelledby="last-h" className="flex min-w-0 flex-col gap-3 rounded-[14px] border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <h2 id="last-h" className="m-0 text-[1.0625rem] font-medium">{t('uebersicht.diagrammTitel')}</h2>
          <p className="m-0 text-[13px] text-muted">{t('uebersicht.diagrammUnter', { zeitraum: zeitraumText })}</p>
        </div>
        {linien.length > 0 && (
          <div className="flex flex-col items-end gap-1 text-sm text-muted">
            <ul aria-label={t('uebersicht.legende')} className="m-0 flex list-none flex-wrap justify-end gap-x-4 gap-y-1 p-0">
              {linien.map((l, i) => (
                <li key={i} className="flex items-center gap-2">
                  <svg width="28" height="8" aria-hidden="true"><line x1="0" y1="4" x2="28" y2="4" stroke={FARBEN[i]} strokeWidth="2" strokeDasharray={MUSTER[i]} /></svg>
                  {l.name}
                </li>
              ))}
            </ul>
            {rest > 0 && <p className="m-0">{t('uebersicht.weitereServer', { n: rest })}</p>}
          </div>
        )}
      </div>
      {laedt && linien.length === 0 && <p className="m-0 text-sm text-muted">{t('server.verlaufLaedt')}</p>}
      {!laedt && linien.length === 0 && <p className="m-0 text-sm text-muted">{t('server.keineVerlaufsdaten')}</p>}
      {linien.length > 0 && (
        <div role="img" aria-label={`${t('uebersicht.diagrammTitel')}, ${t('uebersicht.diagrammUnter', { zeitraum: zeitraumText })}`}>
          <ResponsiveContainer width="100%" height={HOEHE} initialDimension={{ width: 600, height: HOEHE }}>
            <LineChart data={daten} accessibilityLayer={false} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => zeit.format(v)} stroke="var(--muted)" tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <YAxis width={56} domain={[0, 100]} tickFormatter={fmt} stroke="var(--muted)" tick={{ fill: 'var(--muted)', fontSize: 12 }} />
              <Tooltip formatter={(v) => fmt(Number(v))} labelFormatter={(v) => new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'medium' }).format(Number(v))} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)' }} />
              {linien.map((l, i) => (
                <Line key={i} dataKey={`l${i}`} name={l.name} type="monotone" dot={false} connectNulls isAnimationActive={false} stroke={FARBEN[i]} strokeWidth={2} strokeDasharray={MUSTER[i]} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  )
}
