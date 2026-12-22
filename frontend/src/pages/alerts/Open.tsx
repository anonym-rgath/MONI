import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '../../api/client'
import { queryKeys, useAlerts, useRules, useServer } from '../../api/queries'
import type { Alert, Rule } from '../../api/types'
import { useSession } from '../../auth/Session'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Message } from '../../ui/Messages'
import { t, type StringKey } from '../../strings/en'
import { formatValue, isState, labelText } from '../../strings/metrics'
import { Notice } from '../../ui/Notice'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { useTitle } from '../../ui/useTitle'
import { duration, secondsSince, useNow } from '../../ui/Time'
import { StatusBadge } from '../../ui/StatusBadge'
import { mutedUntil } from '../overview/Attention'

const KIND: Record<Rule['op'], StringKey> = { '>': 'alerts.thresholdAbove', '>=': 'alerts.thresholdFrom', '<': 'alerts.thresholdBelow', '<=': 'alerts.thresholdUpTo' }

const ref = (a: Alert) => ({ rule_id: a.rule.id, server_id: a.server.id, key: a.key })

function AckForm({ alert, onDone }: { alert: Alert; onDone: () => void }) {
  const qc = useQueryClient()
  const [comment, setComment] = useState('')
  async function send() {
    await api.post('/alerts/ack', { ...ref(alert), comment: comment.trim() || null })
    await qc.invalidateQueries({ queryKey: queryKeys.alerts })
    onDone()
  }
  return (
    <Form onSubmit={send} submit={t('alerts.acknowledge')}>
      <p className="m-0 text-muted">{t('alerts.ackText')}</p>
      <Field label={t('alerts.ackComment')} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={200} autoComplete="off" />
    </Form>
  )
}

export function Open() {
  useTitle(t('frame.alerts'))
  const qc = useQueryClient()
  const isAdmin = useSession().user?.role === 'admin'
  const [acking, setAcking] = useState<Alert | null>(null)
  const [message, setMessage] = useState('')
  async function unack(a: Alert) {
    setMessage('')
    await api.post('/alerts/unack', ref(a))
    await qc.invalidateQueries({ queryKey: queryKeys.alerts })
    setMessage(t('alerts.unacked'))
  }
  const now = useNow()
  const alerts = useAlerts()
  const rules = useRules().data ?? []
  const server = useServer().data ?? []
  // Pending alerts (still below the minimum duration) do not count as open, as in the overview.
  const isOpen = (alerts.data ?? []).filter((a) => a.state === 'firing').sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'))

  return (
    <section aria-labelledby="offen-h" className="flex flex-col gap-3">
      {alerts.isError && <Notice kind="error">{t('alerts.error')}</Notice>}
      {alerts.isPending && <Loading text={t('alerts.loading')} />}
      {alerts.data && (
        <>
          <h2 id="offen-h" className="m-0 text-title font-semibold tracking-tight">{isOpen.length === 1 ? t('alerts.openOne') : t('alerts.openMany', { n: isOpen.length })}</h2>
          {isOpen.length === 0 && <EmptyState text={t('alerts.none')} />}
          {isOpen.length > 0 && <ul className="m-0 flex list-none flex-col card p-2">
            {isOpen.map((a) => {
              const rule = rules.find((r) => r.id === a.rule.id)
              const threshold = rule?.[a.severity]
              const metric = rule?.metric ?? ''
              // Yes/no metrics only as a state (P6-R8), all others as a value with threshold.
              const value = isState(metric) || !rule || threshold == null
                ? formatValue(metric, a.value)
                : t('alerts.valueThreshold', { value: formatValue(metric, a.value), kind: t(KIND[rule.op]), threshold: formatValue(metric, threshold) })
              const srv = server.find((s) => s.id === a.server.id)
              const muted = !a.muted ? null
                : a.suppressed_by === 'maintenance' ? t('alerts.inMaintenance')
                : a.suppressed_by === 'dependency' ? t('alerts.dependencyDown')
                : ((srv && mutedUntil(srv, now)) || t('status.muted').toLowerCase())
              return (
                <li key={`${a.rule.id}-${a.server.id}-${JSON.stringify(a.labels)}`} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-3 py-3.5 first:border-t-0">
                  <span className="min-w-24"><StatusBadge tone={a.severity === 'critical' ? 'crit' : 'warn'}>{t(a.severity === 'critical' ? 'alerts.critical' : 'alerts.warning')}</StatusBadge></span>
                  <div className="flex min-w-60 flex-1 flex-col gap-0.5">
                    <span className="font-medium">
                      {a.rule.name}{t('alerts.separator')}
                      <Link to={`/server/${a.server.id}`} className="underline underline-offset-3">{a.server.name}</Link>
                    </span>
                    {Object.keys(a.labels).length > 0 && <span className="text-sm wrap-anywhere text-muted">{labelText(a.labels)}</span>}
                    {a.flapping_since && <span className="text-sm text-muted">
                      {t('alerts.flappingSince', { duration: duration(secondsSince(Date.parse(a.flapping_since), now)) })}
                    </span>}
                    {a.acknowledged && <span className="text-sm text-muted">
                      {t('alerts.ackedBy', { user: a.acknowledged.by, duration: a.acknowledged.at ? duration(secondsSince(Date.parse(a.acknowledged.at), now)) : '' })}
                      {a.acknowledged.comment && <>{t('alerts.separator')}{a.acknowledged.comment}</>}
                    </span>}
                  </div>
                  <span className="num font-medium">{value}</span>
                  {a.since && <span className="min-w-27 text-muted">{t('overview.since', { duration: duration(secondsSince(Date.parse(a.since), now)) })}</span>}
                  {muted && <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-meta text-muted">{muted}</span>}
                  {isAdmin && (a.acknowledged
                    ? <Button onClick={() => void unack(a)}>{t('alerts.unacknowledge')}<span className="sr-only"> {a.rule.name} {a.server.name}</span></Button>
                    : <Button onClick={() => { setMessage(''); setAcking(a) }}>{t('alerts.acknowledge')}<span className="sr-only"> {a.rule.name} {a.server.name}</span></Button>)}
                </li>
              )
            })}
          </ul>}
        </>
      )}
      <Message text={message} />
      <Dialog title={t('alerts.ackTitle')} isOpen={acking !== null} onClose={() => setAcking(null)}>
        {acking && <AckForm alert={acking} onDone={() => { setAcking(null); setMessage(t('alerts.acked')) }} />}
        <Button onClick={() => setAcking(null)}>{t('alerts.cancel')}</Button>
      </Dialog>
    </section>
  )
}
