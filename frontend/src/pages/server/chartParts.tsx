import { Area, type TooltipContentProps } from 'recharts'
import type { Line } from './historyData'

// Second and further series are dashed (D11); the colors come from the tokens.
// From the fifth series on the colors repeat, then with their own pattern: up to 8 series each stays unique.
export const COLORS = ['var(--data-1)', 'var(--data-2)', 'var(--data-3)', 'var(--data-4)']
export const pattern = (i: number) => (i === 0 ? undefined : i < COLORS.length ? '6 4' : '2 3')
const color = (i: number) => COLORS[i % COLORS.length]

export const AXIS = { axisLine: false, tickLine: false, tick: { fill: 'var(--muted)', fontSize: 11 } }

// Marker like the line: color and dash pattern, never only color (D11).
const Marker = ({ i }: { i: number }) => (
  <svg width="16" height="8" aria-hidden="true"><line x1="0" y1="4" x2="16" y2="4" stroke={color(i)} strokeWidth="2" strokeDasharray={pattern(i)} /></svg>
)

const timeOfDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

// Decoration: the numbers are also in the chart's aria-label. Series i sits in dataKey "l{i}".
export function InfoBox({ active, payload, label, format }: Partial<TooltipContentProps<number, string>> & { format: (value: number, i: number) => string }) {
  if (!active || !payload?.length) return null
  return (
    <div className="pop rounded-lg bg-surface-inverse px-3 py-2 text-meta text-on-inverse">
      <p className="m-0 mb-1 text-muted-inverse">{timeOfDay.format(Number(label))}</p>
      {payload.filter((p) => p.value != null).map((p) => {
        const i = Number(String(p.dataKey).slice(1))
        return (
          <p key={i} className="m-0 flex items-center gap-2">
            <Marker i={i} />{p.name}<span className="num ml-auto pl-3">{format(Number(p.value), i)}</span>
          </p>
        )
      })}
    </div>
  )
}

// The first series fades from its colour to transparent (the only gradient the design system allows); further series
// only get a faint fill so lines stay readable. fadeId: unique per chart (useId), it names the gradient.
export function Areas({ lines, fadeId }: { lines: Line[]; fadeId: string }) {
  return [
    <defs key="defs">
      <linearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={color(0)} stopOpacity={0.22} />
        <stop offset="1" stopColor={color(0)} stopOpacity={0} />
      </linearGradient>
    </defs>,
    ...lines.map((l, i) => (
      <Area key={i} dataKey={`l${i}`} name={l.name} type="monotone" connectNulls isAnimationActive={false} dot={false}
        activeDot={{ r: 5, strokeWidth: 3, stroke: color(i), fill: 'var(--surface)' }}
        stroke={color(i)} fill={i === 0 ? `url(#${fadeId})` : color(i)} fillOpacity={i === 0 ? 1 : 0.06} strokeWidth={i === 0 ? 2.5 : 2} strokeLinecap="round" strokeDasharray={pattern(i)} />
    )),
  ]
}
