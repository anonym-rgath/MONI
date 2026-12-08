import { useQuery } from '@tanstack/react-query'
import { verlaufOptionen } from '../../api/abfragen'
import { punkteDerSerie } from '../server/verlaufsdaten'

// Auch vom Lastdiagramm genutzt: gleicher Query-Key, die Kurve kommt also aus dem Cache.
export const CPU_METRIK = 'moni_host_cpu_usage_percent'
const B = 96
const H = 28

// Zierde (aria-hidden): die Zahl steht als Text in der Zelle. Skala fest 0–100 %, damit Kurven vergleichbar bleiben.
export function Minikurve({ serverId, bereichMs }: { serverId: number; bereichMs: number }) {
  const { data } = useQuery(verlaufOptionen(serverId, CPU_METRIK, undefined, bereichMs))
  const punkte = punkteDerSerie(data?.series[0]?.points ?? [])
  if (punkte.length < 2) return null // aus einem Punkt wird keine Kurve
  const d = punkte.map((p, i) => `${i ? 'L' : 'M'}${((i / (punkte.length - 1)) * B).toFixed(1)} ${(H - 1 - (Math.min(100, Math.max(0, p.avg)) / 100) * (H - 2)).toFixed(1)}`).join(' ')
  return (
    <svg width={B} height={H} viewBox={`0 0 ${B} ${H}`} aria-hidden="true" className="shrink-0">
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}
