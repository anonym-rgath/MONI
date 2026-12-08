import { useQuery } from '@tanstack/react-query'
import { CPU_METRIK, verlaufOptionen } from '../../api/abfragen'
import { punkteDerSerie } from '../server/verlaufsdaten'

const B = 96
const H = 28

// Zierde (aria-hidden): die Zahl steht als Text in der Zelle. Skala fest 0–100 %, damit Kurven vergleichbar bleiben.
export function Minikurve({ serverId, bereichMs }: { serverId: number; bereichMs: number }) {
  const { data } = useQuery(verlaufOptionen(serverId, CPU_METRIK, undefined, bereichMs))
  const punkte = punkteDerSerie(data?.series[0]?.points ?? [])
  const erster = punkte[0]
  const letzter = punkte.at(-1)
  if (punkte.length < 2 || !erster || !letzter) return null // aus einem Punkt wird keine Kurve
  // x nach Zeitstempel, damit Lücken (Agent offline) ihre echte Dauer behalten wie im großen Diagramm
  const t0 = erster.ts
  const spanne = letzter.ts - t0 || 1
  const d = punkte.map((p, i) => `${i ? 'L' : 'M'}${(((p.ts - t0) / spanne) * B).toFixed(1)} ${(H - 1 - (Math.min(100, Math.max(0, p.avg)) / 100) * (H - 2)).toFixed(1)}`).join(' ')
  return (
    <svg width={B} height={H} viewBox={`0 0 ${B} ${H}`} aria-hidden="true" className="shrink-0">
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
