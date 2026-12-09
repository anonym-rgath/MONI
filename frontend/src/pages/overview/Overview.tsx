import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { useAlerts, useRules, useServer } from '../../api/queries'
import { useSession } from '../../auth/Session'
import { t, type StringKey } from '../../strings/en'
import { Notice } from '../../ui/Notice'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { PageHeader } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { secondsSince, useNow, ago } from '../../ui/Time'
import { TimeRange } from '../../ui/TimeRange'
import { SECTIONS, type SectionId } from '../server/historyData'
import { Attention } from './Attention'
import { brauchtAufmerksamkeit, sortRows } from './urgency'
import { MetricsBar } from './MetricsBar'
import { ServerTable } from './ServerTable'

// Recharts lives only in the chart; it loads on demand so the main bundle stays small.
const LoadChart = lazy(() => import('./LoadChart').then((m) => ({ default: m.LoadChart })))

const PAIR = 'inline-flex min-h-11.5 items-center rounded-lg bg-accent px-4 font-medium text-on-accent'
const Pair = () => <Link to="/verwaltung/server?koppeln=1" className={PAIR}>{t('overview.pair')}</Link>

export function Overview() {
  useTitle(t('frame.overview'))
  const { user } = useSession()
  const now = useNow()
  const servers = useServer()
  const alerts = useAlerts()
  const rules = useRules()
  const [range, setRange] = useState<SectionId>('24h')
  const admin = user?.role === 'admin'
  const list = servers.data
  const error = servers.isError || alerts.isError
  const a = alerts.data ?? []
  const sorted = list ? sortRows(list, a, now) : []
  const problems = sorted.filter((s) => brauchtAufmerksamkeit(s, a))
  const others = sorted.filter((s) => !brauchtAufmerksamkeit(s, a))
  const ms = SECTIONS.find((b) => b.id === range)!.ms

  return (
    <>
      <PageHeader
        title={t('frame.overview')}
        below={list && servers.dataUpdatedAt > 0 && (
          <p className="m-0 text-muted">{t('overview.header', { n: list.length, ago: ago(secondsSince(servers.dataUpdatedAt, now)) })}</p>
        )}
        actions={<>
          <TimeRange label={t('server.range')} value={range} onChoose={setRange}
            options={SECTIONS.map((b) => ({ id: b.id, text: t(`server.range${b.id}` as StringKey) }))} />
          {admin && <Pair />}
        </>}
      />

      {error && <Notice kind="error">{t('overview.managerError')}</Notice>}
      {servers.isPending && <Loading />}
      {list?.length === 0 && <EmptyState text={t('overview.empty')}>{admin && <Pair />}</EmptyState>}
      {list && list.length > 0 && (
        <div className={`flex flex-col gap-6 ${error ? 'opacity-60' : ''}`}>
          <MetricsBar server={list} alerts={a} now={now} updated={servers.dataUpdatedAt} />
          <Suspense fallback={<Loading />}>
            <LoadChart server={sorted} rangeMs={ms} rangeText={t(`server.last${range}` as StringKey)} />
          </Suspense>
          <Attention problems={problems} others={others} alerts={a} rules={rules.data ?? []} now={now} />
          <ServerTable server={list} alerts={a} now={now} rangeMs={ms} />
        </div>
      )}
    </>
  )
}
