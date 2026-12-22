import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { queryKeys, useAgentTokens } from '../../api/queries'
import { ApiError, api } from '../../api/client'
import type { AgentToken, Server } from '../../api/types'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, ConfirmContent } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { instant } from './helpers'
import { CreateToken } from './CreateToken'

function List({ server, onNew, onUndo }: { server: Server; onNew: () => void; onUndo: (t: AgentToken) => void }) {
  const tokens = useAgentTokens(server.id)
  return (
    <>
      {tokens.isError && <Notice kind="error">{errorText(tokens.error)}</Notice>}
      {tokens.isPending && <Loading text={t('admin.loading')} />}
      {tokens.data?.length === 0 && <EmptyState text={t('admin.agentEmpty')} />}
      {tokens.data && tokens.data.length > 0 && (
        <Table id="agent-tokens-h" title={t('admin.agentTokens')} header={[t('admin.colName'), t('admin.colScope'), t('admin.created'), t('admin.colExpires'), t('admin.colActions')]}>
          {tokens.data.map((k) => (
            <tr key={k.id} className="border-t border-border">
              <RowHeader>{k.name ?? k.id}</RowHeader>
              <Cell>{t(k.scope === 'admin' ? 'admin.scopeAdmin' : 'admin.scopeRead')}</Cell>
              <Cell num>{instant(k.created_at)}</Cell>
              <Cell num>{k.expires_at ? instant(k.expires_at) : t('admin.never')}</Cell>
              <Cell><Button onClick={() => onUndo(k)}>{t('admin.revoke')}{' '}<span className="sr-only">{k.name ?? k.id}</span></Button></Cell>
            </tr>
          ))}
        </Table>
      )}
      <div className="flex flex-wrap gap-2">
        <Button kind="primary" onClick={onNew}>{t('admin.createToken')}</Button>
      </div>
    </>
  )
}

// One view in the server's dialog: list, create (with one-time value) or confirmation for revoking.
export function AgentTokens({ server, onClose }: { server: Server | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [view, setView] = useState<'list' | 'new'>('list')
  const [revoke, setRevoke] = useState<AgentToken | null>(null)
  const [message, setMessage] = useState('')
  const [locked, setLocked] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const close = () => { setView('list'); setRevoke(null); setMessage(''); onClose() }
  const reload = () => (server ? qc.invalidateQueries({ queryKey: queryKeys.agentTokens(server.id) }) : Promise.resolve())

  async function undo() {
    if (!server || !revoke) return
    try {
      await api.delete(`/servers/${server.id}/agent-tokens/${revoke.id}`)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { await reload(); throw new ApiError(404, t('admin.agentNotFound')) }
      throw e
    }
    await reload()
    setMessage(t('admin.revoked', { name: revoke.name ?? revoke.id }))
  }

  return (
    <Dialog wide title={t('admin.agentTitle', { name: server?.name ?? '' })} isOpen={server !== null} locked={locked} onClose={close}>
      {server && revoke === null && (view === 'list'
        ? (
          <div ref={list} role="group" aria-label={t('admin.agentTitle', { name: server.name })} tabIndex={-1} className="flex flex-col gap-4">
            <Message text={message} />
            <List server={server} onNew={() => { setMessage(''); setView('new') }} onUndo={(k) => { setMessage(''); setRevoke(k) }} />
            <Button onClick={close}>{t('admin.close')}</Button>
          </div>
        )
        : <CreateToken path={`/servers/${server.id}/agent-tokens`} withSection={false} titleNew={t('admin.newAgentTitle')} onCreated={reload}
            onShown={() => setLocked(true)} onDone={() => { setLocked(false); setView('list') }} onCancel={() => setView('list')} />)}
      {server && revoke !== null && (
        <ConfirmContent text={t('admin.revokeText', { name: revoke.name ?? revoke.id })} action={t('admin.revoke')}
          onClose={() => { flushSync(() => setRevoke(null)); list.current?.focus() }} onConfirm={undo} />
      )}
    </Dialog>
  )
}
