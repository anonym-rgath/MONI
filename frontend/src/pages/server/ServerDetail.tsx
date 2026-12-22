import { Link, Outlet, useLocation, useParams } from 'react-router'
import { useAlerts, useRules, useSingleServer, useSnapshot } from '../../api/queries'
import { ApiError } from '../../api/client'
import { useSession } from '../../auth/Session'
import { t, type StringKey } from '../../strings/en'
import { ErrorBoundary } from '../../ui/ErrorBoundary'
import { Notice } from '../../ui/Notice'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { errorText, Message } from '../../ui/Messages'
import { PageHeader, type Tabs } from '../../ui/PageHeader'
import { StatusBadge } from '../../ui/StatusBadge'
import { TimeRange } from '../../ui/TimeRange'
import { useTitle } from '../../ui/useTitle'
import { secondsSince, useNow, ago } from '../../ui/Time'
import { Suspense, useMemo, useState } from 'react'
import { mutedUntil, row } from '../overview/Attention'
import { brauchtAufmerksamkeit, state } from '../overview/urgency'
import { day } from '../admin/helpers'
import { MARKER } from '../overview/marker'
import { Actions } from './Actions'
import type { ServerContext } from './Tabs'
import { SECTIONS, type SectionId } from './historyData'

const COLOR = { critical: 'text-crit-text', warning: 'text-warn-text' } as const

// As long as the name is unknown: same height as the real header, so that the title does not jump.
const Placeholder = () => <PageHeader title={t('pages.servers')} intro={null} breadcrumbs={[{ text: t('frame.overview'), to: '/' }, { text: t('pages.servers') }]} />

function Unknown() {
  useTitle(t('server.notFound'))
  return (
    <>
      <Placeholder />
      <EmptyState text={t('server.notFound')}><Link to="/" className="text-accent underline underline-offset-3">{t('server.backToOverview')}</Link></EmptyState>
    </>
  )
}

// Invalid ids (not purely numeric) trigger no request.
interface AutoUpdate { enabled: boolean; requested: string | null; last_result: { version: string | null; ok: boolean | null; message: string | null; at: number | null } | null }

export function ServerDetail() {
  const param = useParams().id ?? ''
  return /^\d{1,9}$/.test(param) ? <Detail id={Number(param)} /> : <Unknown />
}

function Detail({ id }: { id: number }) {
  const { user } = useSession()
  const now = useNow()
  const server = useSingleServer(id)
  const snapshot = useSnapshot(id)
  const alerts = useAlerts()
  const rules = useRules()
  const { pathname } = useLocation()
  const [range, setRange] = useState<SectionId>('24h')
  const [message, setMessage] = useState('')
  const s = server.data
  const snap = snapshot.data
  const ms = SECTIONS.find((b) => b.id === range)!.ms
  // 404: the agent has not delivered yet, "not available" is the truth. Any other missing snapshot is loading or an error, never an empty state.
  const noSnapshot = snapshot.error instanceof ApiError && snapshot.error.status === 404
  const ready = snap !== undefined || noSnapshot
  const context = useMemo<ServerContext>(() => ({ id, snapshot: snap, ready, range, rangeMs: ms }), [id, snap, ready, range, ms])
  useTitle(s?.name ?? t('pages.servers'))

  if (!s) {
    const missing = server.error instanceof ApiError && server.error.status === 404
    return (
      <>
        <Placeholder />
        {server.isPending && <Loading text={t('server.loading')} />}
        {server.isError && (
          <EmptyState text={missing ? t('server.notFound') : errorText(server.error)}>
            <Link to="/" className="text-accent underline underline-offset-3">{t('server.backToOverview')}</Link>
          </EmptyState>
        )}
      </>
    )
  }

  const a = alerts.data ?? []
  const z = state(s, a, now)
  const marker = MARKER[z]
  const problem = s.enabled && brauchtAufmerksamkeit(s, a) ? row(s, a, rules.data ?? [], now) : null
  const autoUpdate = s.agent_info?.auto_update as AutoUpdate | null | undefined
  const security = s.is_local ? t('card.managerLocal')
    : s.connection === 'push' ? t('card.agentPush')
    : s.security === 'mtls' ? (s.cert_not_after ? t('server.mtlsUntil', { date: day(s.cert_not_after) }) : t('server.mtls'))
    : s.security === 'token' ? t('server.token') : null
  const meta = [
    s.agent_version ? t(s.update_available ? 'server.agentOutdated' : 'server.agent', { version: s.agent_version }) : null,
    security,
    s.url,
    s.last_seen ? t('card.lastSeen', { ago: ago(secondsSince(Date.parse(s.last_seen), now)) }) : t('card.neverSeen'),
    mutedUntil(s, now),
  ].filter(Boolean).join(' · ')

  const count = snap?.containers?.length ?? 0
  const scripts = snap?.host?.script_checks ?? []
  const watched = (snap?.host?.services?.length ?? 0) + (snap?.host?.watched_processes?.length ?? 0) + scripts.length
  const down = (snap?.host?.services ?? []).filter((x) => !x.running).length + (snap?.host?.watched_processes ?? []).filter((x) => x.count === 0).length
    + scripts.filter((x) => x.status !== 'ok').length
  const admin = user?.role === 'admin'
  const tab: Tabs[] = [
    { to: `/server/${id}`, text: t('server.summary'), end: true },
    { to: `/server/${id}/containers`, text: t('server.containers'), addition: count > 0 ? String(count) : undefined },
    { to: `/server/${id}/file-systems`, text: t('server.fileSystems') },
    { to: `/server/${id}/network`, text: t('server.network') },
    ...(watched > 0 ? [{ to: `/server/${id}/services`, text: t('server.services'), addition: down > 0 ? String(down) : undefined }] : []),
    ...(admin && s.connection !== 'push' ? [{ to: `/server/${id}/logs`, text: t('server.logs') }] : []),
    { to: `/server/${id}/alerts`, text: t('frame.alerts') },
  ]

  const needsSnapshot = !/\/(alerts|logs)\/?$/.test(pathname)
  const rangeVisible = !/\/(file-systems|alerts|services|logs)\/?$/.test(pathname) // no effect there
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">{s.name}<StatusBadge tone={marker.tone}>{t(marker.text)}</StatusBadge></span>}
        breadcrumbs={[{ text: t('frame.overview'), to: '/' }, { text: s.name }]}
        actions={(rangeVisible || admin) && (
          <>
            {rangeVisible && (
              <TimeRange label={t('server.range')} value={range} onChoose={setRange}
                options={SECTIONS.map((b) => ({ id: b.id, text: t(`server.range${b.id}` as StringKey) }))} />
            )}
            {admin && <Actions server={s} muted={Boolean(mutedUntil(s, now))} onMessage={setMessage} />}
          </>
        )}
        intro={(
          <span className="text-text">
            {problem ? <><span className={`font-medium ${COLOR[problem.severity]}`}>{t(problem.severity === 'critical' ? 'overview.severityCritical' : 'overview.severityWarning')}:</span> {problem.text}</>
              : s.enabled ? t('server.noProblems') : t('server.disabledNotPolled')}
          </span>
        )}
        below={<p className="m-0 text-meta wrap-anywhere text-muted">{meta}</p>}
        tab={tab}
        tabLabel={t('server.tabsLabel')}
      />
      <Message text={message} />
      {server.isError && <Notice kind="error">{t('overview.managerError')}</Notice>}{/* old data stays, as in the overview */}
      {s.last_error && !problem?.text.includes(s.last_error) && <Notice kind="error">{s.last_error}</Notice>}{/* if the error is already in the problem line, do not repeat it */}
      {admin && s.update_available && (
        <Notice>
          {s.update_command
            ? <>{t('server.updateLinux')}<code className="code mt-2 block break-all">{s.update_command}</code></>
            : s.os_family === 'windows' && autoUpdate?.enabled
              ? t('server.updateAutomatic')
              : t(s.os_family === 'windows' ? 'server.updateWindows' : 'server.updateOther')}
        </Notice>
      )}
      {admin && autoUpdate?.last_result?.ok === false && (
        <Notice kind="error">{t('server.updateFailed', { version: autoUpdate.last_result.version ?? '?', message: autoUpdate.last_result.message ?? '' })}</Notice>
      )}
      {s.last_error && s.security === 'mtls' && (
        <Notice>{t('server.pairBefore')}<code className="num">{t('server.pairCommand')}</code>{t('server.pairAfter')}</Notice>
      )}
      {needsSnapshot && snapshot.isError && !noSnapshot && !server.isError && <Notice kind="error">{errorText(snapshot.error)}</Notice>}
      {needsSnapshot && snapshot.isPending && <Loading text={t('server.loading')} />}
      {/* a throwing tab leaves header and tabs in place; a tab change resets the boundary */}
      <ErrorBoundary key={pathname}>
        <Suspense fallback={<Loading text={t('server.loading')} />}><Outlet context={context} /></Suspense>
      </ErrorBoundary>
    </>
  )
}
