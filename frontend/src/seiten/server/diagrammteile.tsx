import { Area, type TooltipContentProps } from 'recharts'
import type { Linie } from './verlaufsdaten'

// Zweite und weitere Reihen sind gestrichelt (D11); die Farben stammen aus den Tokens.
// Ab der fünften Reihe wiederholen sich die Farben, dann mit eigenem Muster: bis 8 Reihen bleibt jede eindeutig.
export const FARBEN = ['var(--accent)', 'var(--muted)', 'var(--warn)', 'var(--ok)']
export const muster = (i: number) => (i === 0 ? undefined : i < FARBEN.length ? '6 4' : '2 3')
const farbe = (i: number) => FARBEN[i % FARBEN.length]

export const ACHSE = { axisLine: false, tickLine: false, tick: { fill: 'var(--muted)', fontSize: 11 } }

// Marke wie die Linie: Farbe und Strichmuster, nie nur Farbe (D11).
const Marke = ({ i }: { i: number }) => (
  <svg width="16" height="8" aria-hidden="true"><line x1="0" y1="4" x2="16" y2="4" stroke={farbe(i)} strokeWidth="2" strokeDasharray={muster(i)} /></svg>
)

const uhrzeit = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

// Zierde: die Zahlen stehen auch im aria-label des Diagramms. Die Reihe i steckt im dataKey "l{i}".
export function InfoBox({ active, payload, label, format }: Partial<TooltipContentProps<number, string>> & { format: (wert: number, i: number) => string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-md bg-surface px-3 py-2 text-xs text-text shadow-[0_0_0_1px_var(--karte-rand),0_4px_12px_var(--karte-schatten)]">
      <p className="m-0 mb-1 text-muted">{uhrzeit.format(Number(label))}</p>
      {payload.filter((p) => p.value != null).map((p) => {
        const i = Number(String(p.dataKey).slice(1))
        return (
          <p key={i} className="m-0 flex items-center gap-2">
            <Marke i={i} />{p.name}<span className="num ml-auto pl-3">{format(Number(p.value), i)}</span>
          </p>
        )
      })}
    </div>
  )
}

export function Flaechen({ linien }: { linien: Linie[] }) {
  return linien.map((l, i) => (
    <Area key={i} dataKey={`l${i}`} name={l.name} type="monotone" connectNulls isAnimationActive={false} dot={false} activeDot={{ r: 4 }}
      stroke={farbe(i)} fill={farbe(i)} fillOpacity={0.1} strokeWidth={2} strokeLinecap="round" strokeDasharray={muster(i)} />
  ))
}
