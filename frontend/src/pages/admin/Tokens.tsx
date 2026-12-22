import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useTokens } from '../../api/queries'
import { api } from '../../api/client'
import type { Token } from '../../api/types'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { PageActions } from '../../ui/PageHeader'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { Count } from '../../ui/Toolbar'
import { useLeaving } from '../../ui/useLeaving'
import { instant } from './helpers'
import { CreateToken } from './CreateToken'

export function Tokens() {
  const qc = useQueryClient()
  const tokens = useTokens()
  const [fresh, setFresh] = useState(false)
  const [locked, setLocked] = useState(false)
  const [revoke, setRevoke] = useState<Token | null>(null)
  const [message, setMessage] = useState('')
  const reload = () => qc.invalidateQueries({ queryKey: queryKeys.tokens })
  const { leave, entry } = useLeaving(reload)

  return (
    <div className="flex flex-col gap-4">
      <PageActions><Button kind="primary" onClick={() => { setMessage(''); setFresh(true) }}>{t('admin.createToken')}</Button></PageActions>
      <Message sticky text={message} />
      {tokens.isError && <Notice kind="error">{errorText(tokens.error)}</Notice>}
      {tokens.isPending && <Loading text={t('admin.loading')} />}
      {tokens.data?.length === 0 && <EmptyState text={t('admin.tokensEmpty')} />}
      {tokens.data && tokens.data.length > 0 && (
        <Table single left={<Count n={tokens.data.length} />} id="tokens-h" title={t('admin.tokenList')} header={[t('admin.colName'), t('admin.colScope'), t('admin.created'), t('admin.colCreatedBy'), t('admin.colExpires'), t('admin.colLastUsed'), t('admin.colActions')]}>
          {tokens.data.map((k) => (
            <tr key={k.id} {...entry(k.id)} className="border-t border-border">
              <RowHeader>{k.name}</RowHeader>
              <Cell>{t(k.scope === 'admin' ? 'admin.scopeAdmin' : 'admin.scopeRead')}</Cell>
              <Cell num>{instant(k.created_at)}</Cell>
              <Cell><span className="break-all">{k.created_by ?? t('admin.noCreator')}</span></Cell>
              <Cell num>{k.expires_at ? instant(k.expires_at) : t('admin.never')}</Cell>
              <Cell num>{k.last_used_at ? instant(k.last_used_at) : t('admin.never')}</Cell>
              <Cell><Button onClick={() => { setMessage(''); setRevoke(k) }}>{t('admin.revoke')}{' '}<span className="sr-only">{k.name}</span></Button></Cell>
            </tr>
          ))}
        </Table>
      )}

      <Dialog title={t('admin.createToken')} isOpen={fresh} locked={locked} onClose={() => setFresh(false)}>
        <CreateToken path="/tokens" withSection defaultDays="90" titleNew={t('admin.newTokenTitle')} onCreated={reload} onShown={() => setLocked(true)}
          onDone={() => { setLocked(false); setFresh(false) }} onCancel={() => setFresh(false)} />
      </Dialog>
      <Confirm title={t('admin.revokeTitle')} text={revoke ? t('admin.revokeText', { name: revoke.name }) : ''} action={t('admin.revoke')}
        isOpen={revoke !== null} onClose={() => setRevoke(null)}
        onConfirm={async () => { await api.delete(`/tokens/${revoke!.id}`); leave(revoke!.id); setMessage(t('admin.revoked', { name: revoke!.name })) }} />
    </div>
  )
}
