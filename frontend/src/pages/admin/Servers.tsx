import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { queryKeys, useEnrollments, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Enrollment, Server as ServerEntry } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { PageActions } from '../../ui/PageHeader'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { Count } from '../../ui/Toolbar'
import { useLeaving } from '../../ui/useLeaving'
import { AgentTokens } from './AgentTokens'
import { day, instant } from './helpers'
import { InstallAgent } from './InstallAgent'
import { Pair, PushToken } from './Pair'
import { kind } from '../overview/marker'
import { ServerGrouping } from './ServerGrouping'

const STATUS: Record<ServerEntry['status'], { text: StringKey; tone: Tone }> = {
  ok: { text: 'status.ok', tone: 'ok' }, unknown: { text: 'status.unknown', tone: 'neutral' },
  unreachable: { text: 'status.unreachable', tone: 'crit' }, error: { text: 'status.error', tone: 'crit' },
}
const COLUMNS: StringKey[] = ['admin.colName', 'admin.colKind', 'admin.colStatus', 'admin.colAgent', 'admin.colUrl', 'admin.colCertificate', 'admin.colActions']
const WAITING: StringKey[] = ['admin.colName', 'admin.colOs', 'admin.colUrl', 'admin.colValidUntil', 'admin.colActions']

type Action = { kind: 'remove' | 'disable' | 'renew'; server: ServerEntry }

export function Server() {
  const qc = useQueryClient()
  const list = useServer()
  const waiting = useEnrollments()
  const [install, setInstall] = useState(false)
  const [cancel, setCancel] = useState<Enrollment | null>(null)
  const [params, setParams] = useSearchParams()
  const [pair, setPair] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [tokensOf, setTokensOf] = useState<ServerEntry | null>(null)
  const [grouping, setGrouping] = useState<ServerEntry | null>(null)
  const [message, setMessage] = useState('')
  const [renewed, setRenewed] = useState<{ name: string; token: string } | null>(null) // one-time value: state only
  const reload = () => qc.invalidateQueries({ queryKey: queryKeys.server, exact: true })
  const servers = useLeaving(reload)
  const installs = useLeaving(() => qc.invalidateQueries({ queryKey: queryKeys.enrollments, exact: true }))

  // ?pair=1 (link from the overview) opens the dialog once; then the parameter disappears.
  const demanded = params.has('pair')
  if (demanded && !pair) setPair(true) // adjust state during render, no effect needed
  useEffect(() => { if (demanded) setParams({}, { replace: true }) }, [demanded, setParams])

  const enable = useMutation({
    mutationFn: (s: ServerEntry) => api.patch(`/servers/${s.id}`, { enabled: true }),
    onSuccess: async () => { await reload(); setMessage(t('server.enabledMessage')) },
    gcTime: 0,
  })

  return (
    <div className="flex flex-col gap-4">
      <PageActions>
        <Button onClick={() => { setMessage(''); setInstall(true) }}>{t('admin.install')}</Button>
        <Button kind="primary" onClick={() => { setMessage(''); setPair(true) }}>{t('admin.pair')}</Button>
      </PageActions>
      <Message sticky text={message} />
      {list.isError && <Notice kind="error">{errorText(list.error)}</Notice>}
      {enable.error && <Notice kind="error">{errorText(enable.error)}</Notice>}
      {list.isPending && <Loading text={t('admin.loading')} />}
      {list.data?.length === 0 && <EmptyState text={t('admin.serversEmpty')} />}
      {list.data && list.data.length > 0 && (
        <Table single left={<Count n={list.data.length} />} id="server-h" title={t('admin.serverList')} header={COLUMNS.map((k) => t(k))}>
          {list.data.map((s) => {
            const st = s.enabled ? STATUS[s.status] : { text: 'status.disabled' as const, tone: 'neutral' as const }
            const name = <>{' '}<span className="sr-only">{s.name}</span></>
            return (
              <tr key={s.id} {...servers.entry(s.id)} className="border-t border-border">
                <RowHeader>
                  {s.name}
                  {(s.tags ?? []).length > 0 && <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                    {s.tags.map((tag) => <span key={tag} className="rounded-full bg-surface-2 px-2 py-0.5 text-meta font-normal text-muted">{tag}</span>)}
                  </span>}
                </RowHeader>
                <Cell>{t(kind(s))}</Cell>
                <Cell><StatusBadge tone={st.tone}>{t(st.text)}</StatusBadge></Cell>
                <Cell>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="num">{s.agent_version ?? '–'}</span>
                    {s.update_available && <StatusBadge tone="warn">{t('admin.updateAvailable')}</StatusBadge>}
                  </span>
                </Cell>
                <Cell><span className="code break-all">{s.url ?? '–'}</span></Cell>
                <Cell num>{day(s.cert_not_after)}</Cell>
                <Cell>
                  <div className="flex flex-wrap gap-2">
                    {s.enabled
                      ? <Button onClick={() => { setMessage(''); setAction({ kind: 'disable', server: s }) }}>{t('server.disable')}{name}</Button>
                      : <Button disabled={enable.isPending} onClick={() => { setMessage(''); enable.mutate(s) }}>{t('server.enable')}{name}</Button>}
                    <Button onClick={() => { setMessage(''); setGrouping(s) }}>{t('admin.edit')}{name}</Button>
                    {s.connection === 'push' && <Button onClick={() => { setMessage(''); setAction({ kind: 'renew', server: s }) }}>{t('admin.renewPushToken')}{name}</Button>}
                    {s.security === 'mtls' && <Button onClick={() => { setMessage(''); setTokensOf(s) }}>{t('admin.agentTokens')}{name}</Button>}
                    {!s.is_local && <Button onClick={() => { setMessage(''); setAction({ kind: 'remove', server: s }) }}>{t('admin.remove')}{name}</Button>}
                  </div>
                </Cell>
              </tr>
            )
          })}
        </Table>
      )}

      {waiting.data && waiting.data.length > 0 && (
        <Table id="waiting-h" title={t('admin.waitingList')} header={WAITING.map((k) => t(k))}>
          {waiting.data.map((e) => (
            <tr key={e.id} {...installs.entry(e.id)} className="border-t border-border">
              <RowHeader>{e.name}</RowHeader>
              <Cell>{t(e.os === 'linux' ? 'admin.installLinux' : 'admin.installWindows')}</Cell>
              <Cell><span className="code break-all">{e.url}</span></Cell>
              <Cell num>{instant(e.expires_at)}</Cell>
              <Cell><Button onClick={() => { setMessage(''); setCancel(e) }}>{t('admin.cancelInstall')}{' '}<span className="sr-only">{e.name}</span></Button></Cell>
            </tr>
          ))}
        </Table>
      )}

      <Dialog title={t('admin.install')} isOpen={install} onClose={() => setInstall(false)}>
        <InstallAgent onCancel={() => setInstall(false)} onDone={() => setInstall(false)} />
      </Dialog>
      <Confirm title={t('admin.cancelInstallTitle')} text={cancel ? t('admin.cancelInstallText', { name: cancel.name }) : ''} action={t('admin.cancelInstallTitle')}
        isOpen={cancel !== null} onClose={() => setCancel(null)}
        onConfirm={async () => {
          await api.delete(`/agent-enrollments/${cancel!.id}`)
          installs.leave(cancel!.id)
          setMessage(t('admin.installCanceled', { name: cancel!.name }))
        }} />
      <Dialog title={t('admin.pair')} isOpen={pair} onClose={() => setPair(false)}>
        <Pair onCancel={() => setPair(false)} onDone={(pushed) => { setPair(false); setMessage(t(pushed ? 'admin.pushAdded' : 'admin.paired')) }} />
      </Dialog>
      <Dialog title={grouping ? t('admin.editServer', { name: grouping.name }) : ''} isOpen={grouping !== null} onClose={() => setGrouping(null)}>
        {grouping && <ServerGrouping server={grouping} onDone={() => { setGrouping(null); setMessage(t('admin.serverSaved')) }} />}
        <Button onClick={() => setGrouping(null)}>{t('admin.cancel')}</Button>
      </Dialog>
      <AgentTokens server={tokensOf} onClose={() => setTokensOf(null)} />
      <Confirm title={t('admin.removeTitle')} text={action?.kind === 'remove' ? t('admin.removeText', { name: action.server.name }) : ''} action={t('admin.remove')}
        isOpen={action?.kind === 'remove'} onClose={() => setAction(null)}
        onConfirm={async () => { await api.delete(`/servers/${action!.server.id}`); servers.leave(action!.server.id); setMessage(t('admin.removed', { name: action!.server.name })) }} />
      <Confirm title={t('admin.renewPushTokenTitle')} text={action?.kind === 'renew' ? t('admin.renewPushTokenText', { name: action.server.name }) : ''} action={t('admin.renewPushToken')}
        isOpen={action?.kind === 'renew'} onClose={() => setAction(null)}
        onConfirm={async () => {
          const s = action!.server
          const r = await api.post<{ push_token: string }>(`/servers/${s.id}/push-token`, {})
          setRenewed({ name: s.name, token: r.push_token })
        }} />
      <Dialog title={renewed ? t('admin.pushTokenFor', { name: renewed.name }) : ''} isOpen={renewed !== null} onClose={() => setRenewed(null)}>
        {renewed && <PushToken name={renewed.name} token={renewed.token} onDone={() => { setRenewed(null); setMessage(t('admin.pushTokenRenewed')) }} />}
      </Dialog>
      <Confirm title={t('server.disableTitle')} text={action?.kind === 'disable' ? t('server.disableText', { name: action.server.name }) : ''} action={t('server.disable')}
        isOpen={action?.kind === 'disable'} onClose={() => setAction(null)}
        onConfirm={async () => { await api.patch(`/servers/${action!.server.id}`, { enabled: false }); await reload(); setMessage(t('server.disabledMessage')) }} />
    </div>
  )
}
