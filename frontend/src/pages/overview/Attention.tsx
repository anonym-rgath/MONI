import { Link } from 'react-router'
import type { Alert, Rule, Server } from '../../api/types'
import { t } from '../../strings/en'
import { formatValue, isState, labelText, metricName } from '../../strings/metrics'
import { duration, local, secondsSince } from '../../ui/Time'
import { Icon } from '../../ui/Icon'
import { openAlerts, state } from './urgency'

export interface Row { server: Server; severity: 'critical' | 'warning'; text: string; since: number | null }

export const mutedUntil = (s: Server, now: number) => (s.muted_until && Date.parse(s.muted_until) > now ? t('card.mutedUntil', { time: local(Date.parse(s.muted_until), now) }) : null)

export function row(server: Server, alerts: Alert[], rules: Rule[], now: number): Row {
  const z = state(server, alerts, now)
  if (z === 'error') {
    const text = server.status === 'error'
      ? (server.last_error ? t('overview.errorWith', { error: server.last_error }) : t('overview.error'))
      : (server.failures === 1 ? t('overview.unreachablePoll') : server.failures > 1 ? t('overview.unreachablePolls', { n: server.failures }) : t('overview.unreachable'))
    return { server, severity: 'critical', text, since: null }
  }
  const isOpen = openAlerts(server.id, alerts)
  const a = isOpen[0]!
  const rule = rules.find((r) => r.id === a.rule.id)
  const metric = rule?.metric ?? ''
  const location = labelText(a.labels)
  const threshold = rule?.[a.severity]
  // Yes/no metrics as a state ("Container photoprism: stopped"), never as a number with a threshold.
  const text = isState(metric)
    ? t('overview.stateRow', { who: location || metricName(metric), state: formatValue(metric, a.value) }) + t('overview.ruleSuffix', { rule: a.rule.name })
    : t('overview.alertRow', {
        rule: a.rule.name,
        location: location ? t('overview.alertLocation', { location }) : '',
        value: formatValue(metric, a.value),
        threshold: threshold == null ? '' : t('overview.alertThreshold', { threshold: formatValue(metric, threshold) }),
      })
  return { server, severity: z === 'critical' ? 'critical' : 'warning', text: isOpen.length > 1 ? `${text} · ${t('overview.more', { n: isOpen.length - 1 })}` : text, since: a.since ? Date.parse(a.since) : null }
}

const BOX = 'card px-5 py-4.5'
const DOT = { critical: 'bg-crit', warning: 'bg-warn' } as const
const COLOR = { critical: 'text-crit-text', warning: 'text-warn-text' } as const

// problems and others are already sorted by urgency.
export function Attention({ problems, others, alerts, rules, now }: { problems: Server[]; others: Server[]; alerts: Alert[]; rules: Rule[]; now: number }) {
  if (problems.length === 0) return (
    <p role="status" className={`m-0 flex items-center gap-3 ${BOX}`}>
      <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-ok-bg text-ok-text"><Icon name="checkc" size={16} /></span>
      {t('overview.allNormal')}
    </p>
  )
  const muted = others.filter((s) => state(s, alerts, now) === 'muted').length
  return (
    <section aria-labelledby="att-h" className={`flex flex-col gap-3 ${BOX}`}>
      <h2 id="att-h" className="m-0 flex items-center gap-3 text-title font-semibold tracking-tight">
        <span aria-hidden="true" className="grid size-8 place-items-center rounded-full bg-warn-bg text-warn-text"><Icon name="alert" size={16} /></span>
        {problems.length === 1 ? t('overview.attentionOne') : t('overview.attentionMany', { n: problems.length })}
      </h2>
      <ul className="m-0 flex list-none flex-col p-0">
        {problems.map((s) => {
          const z = row(s, alerts, rules, now)
          return (
            <li key={s.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border py-2.5 first:border-t-0">
              <span className={`inline-flex min-w-24 items-center gap-2 font-medium ${COLOR[z.severity]}`}><span aria-hidden="true" className={`size-2 rounded-full ${DOT[z.severity]}`} />{t(z.severity === 'critical' ? 'overview.severityCritical' : 'overview.severityWarning')}</span>
              <Link to={`/server/${s.id}`} className="font-medium underline underline-offset-3">{s.name}</Link>
              <span className="wrap-anywhere">{z.text}</span>
              {mutedUntil(s, now) && <span className="text-muted">{mutedUntil(s, now)}</span>}
              {z.since != null && <span className="text-muted">{t('overview.since', { duration: duration(secondsSince(z.since, now)) })}</span>}
            </li>
          )
        })}
      </ul>
      <p className="m-0 text-muted">
        {others.length > 0 && <>{t(muted > 0 ? 'overview.othersMuted' : 'overview.others', { n: others.length, m: muted })}{'. '}</>}
        <Link to="/alerts" className="font-medium text-text underline underline-offset-3">{t('overview.allAlerts')}</Link>
      </p>
    </section>
  )
}
