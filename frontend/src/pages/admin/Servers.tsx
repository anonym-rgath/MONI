import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'
import { queryKeys, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Server as ServerEintrag } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { AgentTokens } from './AgentTokens'
import { day } from './helpers'
import { Pair } from './Pair'

const STATUS: Record<ServerEintrag['status'], { text: StringKey; tone: Tone }> = {
  ok: { text: 'status.ok', tone: 'ok' }, unknown: { text: 'status.unknown', tone: 'neutral' },
  unreachable: { text: 'status.unreachable', tone: 'crit' }, error: { text: 'status.error', tone: 'crit' },
}
const kind = (s: ServerEintrag): StringKey => (s.is_local ? 'card.managerLocal' : s.security === 'mtls' ? 'card.agentMtls' : 'card.agentToken')
const COLUMNS: StringKey[] = ['admin.colName', 'admin.colKind', 'admin.colStatus', 'admin.colUrl', 'admin.colCertificate', 'admin.colActions']

type Action = { kind: 'remove' | 'disable'; server: ServerEintrag }

export function Server() {
  const qc = useQueryClient()
  const list = useServer()
  const [params, setParams] = useSearchParams()
  const [pair, setPair] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [tokensOf, setTokensOf] = useState<ServerEintrag | null>(null)
  const [message, setMessage] = useState('')
  const reload = () => qc.invalidateQueries({ queryKey: queryKeys.server, exact: true })

  // ?koppeln=1 (link from the overview) opens the dialog once; then the parameter disappears.
  const demanded = params.has('koppeln')
  if (demanded && !pair) setPair(true) // adjust state during render, no effect needed
  useEffect(() => { if (demanded) setParams({}, { replace: true }) }, [demanded, setParams])

  const enable = useMutation({
    mutationFn: (s: ServerEintrag) => api.patch(`/servers/${s.id}`, { enabled: true }),
    onSuccess: async () => { await reload(); setMessage(t('server.enabledMessage')) },
    gcTime: 0,
  })

  const header = (
    <Button kind="primary" onClick={() => { setMessage(''); setPair(true) }}>{t('admin.pair')}</Button>
  )

  return (
    <div className="flex flex-col gap-4">
      <Message text={message} />
      {list.isError && <Notice kind="error">{errorText(list.error)}</Notice>}
      {enable.error && <Notice kind="error">{errorText(enable.error)}</Notice>}
      {list.isPending && <Loading text={t('admin.loading')} />}
      {list.data?.length === 0 && <EmptyState text={t('admin.serversEmpty')}>{header}</EmptyState>}
      {list.data && list.data.length > 0 && (
        <Table id="server-h" title={t('admin.serverList')} header={COLUMNS.map((k) => t(k))} action={header}>
          {list.data.map((s) => {
            const st = s.enabled ? STATUS[s.status] : { text: 'status.disabled' as const, tone: 'neutral' as const }
            const name = <>{' '}<span className="sr-only">{s.name}</span></>
            return (
              <tr key={s.id} className="border-t border-border">
                <RowHeader>{s.name}</RowHeader>
                <Cell>{t(kind(s))}</Cell>
                <Cell><StatusBadge tone={st.tone}>{t(st.text)}</StatusBadge></Cell>
                <Cell><span className="num break-all">{s.url ?? '–'}</span></Cell>
                <Cell num>{day(s.cert_not_after)}</Cell>
                <Cell>
                  <div className="flex flex-wrap gap-2">
                    {s.enabled
                      ? <Button onClick={() => { setMessage(''); setAction({ kind: 'disable', server: s }) }}>{t('server.disable')}{name}</Button>
                      : <Button disabled={enable.isPending} onClick={() => { setMessage(''); enable.mutate(s) }}>{t('server.enable')}{name}</Button>}
                    {s.security === 'mtls' && <Button onClick={() => { setMessage(''); setTokensOf(s) }}>{t('admin.agentTokens')}{name}</Button>}
                    {!s.is_local && <Button onClick={() => { setMessage(''); setAction({ kind: 'remove', server: s }) }}>{t('admin.remove')}{name}</Button>}
                  </div>
                </Cell>
              </tr>
            )
          })}
        </Table>
      )}

      <Dialog title={t('admin.pair')} isOpen={pair} onClose={() => setPair(false)}>
        <Pair onCancel={() => setPair(false)} onDone={() => { setPair(false); setMessage(t('admin.paired')) }} />
      </Dialog>
      <AgentTokens server={tokensOf} onClose={() => setTokensOf(null)} />
      <Confirm title={t('admin.removeTitle')} text={action?.kind === 'remove' ? t('admin.removeText', { name: action.server.name }) : ''} action={t('admin.remove')}
        isOpen={action?.kind === 'remove'} onClose={() => setAction(null)}
        onConfirm={async () => { await api.delete(`/servers/${action!.server.id}`); await reload(); setMessage(t('admin.removed')) }} />
      <Confirm title={t('server.disableTitle')} text={action?.kind === 'disable' ? t('server.disableText', { name: action.server.name }) : ''} action={t('server.disable')}
        isOpen={action?.kind === 'disable'} onClose={() => setAction(null)}
        onConfirm={async () => { await api.patch(`/servers/${action!.server.id}`, { enabled: false }); await reload(); setMessage(t('server.disabledMessage')) }} />
    </div>
  )
}
