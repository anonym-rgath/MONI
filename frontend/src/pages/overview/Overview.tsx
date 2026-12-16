import { lazy, Suspense, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { allTags } from '../../ui/tags'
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
import { Icon } from '../../ui/Icon'
import { Attention } from './Attention'
import { FullestDisk } from './FullestDisk'
import { brauchtAufmerksamkeit, sortRows } from './urgency'
import { MetricsBar } from './MetricsBar'
import { ServerTable } from './ServerTable'

// Recharts lives only in the chart; it loads on demand so the main bundle stays small.
const LoadChart = lazy(() => import('./LoadChart').then((m) => ({ default: m.LoadChart })))

const PAIR = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 font-medium text-on-primary md:min-h-10'
const Pair = () => <Link to="/admin/servers?pair=1" className={PAIR}><Icon name="plus" size={16} />{t('overview.pair')}</Link>

export function Overview() {
  useTitle(t('frame.overview'))
  const { user } = useSession()
  const now = useNow()
  const servers = useServer()
  const alerts = useAlerts()
  const rules = useRules()
  const [range, setRange] = useState<SectionId>('24h')
  const admin = user?.role === 'admin'
  // ?tag=prod narrows the whole page to the servers with that tag (shareable link).
  const [params, setParams] = useSearchParams()
  const tags = allTags(servers.data ?? [])
  const tag = params.get('tag')
  const filtered = tag && tags.includes(tag)
  const list = filtered ? servers.data?.filter((s) => s.tags?.includes(tag)) : servers.data
  const error = servers.isError || alerts.isError
  const ids = new Set(list?.map((s) => s.id))
  const a = (alerts.data ?? []).filter((x) => !filtered || ids.has(x.server.id))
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
          {tags.length > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t('overview.tagFilter')}</span>
              <select value={filtered ? tag : ''} onChange={(e) => setParams(e.target.value ? { tag: e.target.value } : {}, { replace: true })}
                className="min-h-11 rounded-xl border border-control bg-surface px-3 md:min-h-10">
                <option value="">{t('overview.allTags')}</option>
                {tags.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
          )}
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
          <MetricsBar server={list} alerts={a} />
          <div className="flex flex-wrap gap-4">
            <div className="flex min-w-0 flex-[2_1_560px]">
              <Suspense fallback={<Loading />}>
                <LoadChart server={sorted} rangeMs={ms} rangeText={t(`server.last${range}` as StringKey)} />
              </Suspense>
            </div>
            <FullestDisk server={list} />
          </div>
          <Attention problems={problems} others={others} alerts={a} rules={rules.data ?? []} now={now} />
          <ServerTable server={list} alerts={a} now={now} rangeMs={ms} />
        </div>
      )}
    </>
  )
}
