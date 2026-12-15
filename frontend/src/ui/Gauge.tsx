// Half circle of ticks for one value against a warning and a critical limit (design system "Gauge").
// Decoration: the caller states value and limit as text; the SVG is aria-hidden.
const TICKS = 41

export function Gauge({ value, warn, crit }: { value: number; warn: number; crit: number }) {
  const ticks = Array.from({ length: TICKS }, (_, i) => {
    const share = (i / (TICKS - 1)) * 100
    const angle = Math.PI * (1 - i / (TICKS - 1))
    const [x1, y1, x2, y2] = [150 + 128 * Math.cos(angle), 150 - 128 * Math.sin(angle), 150 + 104 * Math.cos(angle), 150 - 104 * Math.sin(angle)]
    const filled = share <= value
    const color = !filled ? 'var(--muted-feature)' : share >= crit ? 'var(--crit)' : share >= warn ? 'var(--warn)' : 'var(--ok)'
    return <path key={i} d={`M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`} stroke={color} strokeOpacity={filled ? 1 : 0.35} strokeWidth="5" strokeLinecap="round" />
  })
  return <svg aria-hidden="true" viewBox="0 0 300 160" className="block w-full">{ticks}</svg>
}
