import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useUsers } from '../../api/queries'
import { api } from '../../api/client'
import type { Users as BenutzerEintrag } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'
import { CreateUser, SetPassword, ChangeRole } from './UserForms'
import { instant } from './helpers'

type Kind = 'new' | 'role' | 'password' | 'disable' | 'twoFactor' | 'delete'
const COLUMNS: StringKey[] = ['admin.colName', 'admin.colEmail', 'admin.colRole', 'admin.colKind', 'admin.colTwoFactor', 'admin.colStatus', 'admin.colLastSignIn', 'admin.colActions']

export function Users() {
  const qc = useQueryClient()
  const list = useUsers()
  const [dialog, setDialog] = useState<{ kind: Kind; u?: BenutzerEintrag } | null>(null)
  const [message, setMessage] = useState('')
  const reload = () => qc.invalidateQueries({ queryKey: queryKeys.users })
  const u = dialog?.u
  const display = u ? u.name || u.email : ''
  const close = () => setDialog(null)
  const done = (text: string) => () => { close(); setMessage(text) }
  const open = (kind: Kind, target?: BenutzerEintrag) => { setMessage(''); setDialog({ kind, u: target }) }

  // No consequences, hence no confirmation: enable and unlock.
  const direkt = useMutation({
    mutationFn: async (a: { u: BenutzerEintrag; gone: 'aktivieren' | 'entsperren' }) =>
      a.gone === 'aktivieren' ? api.patch(`/users/${a.u.id}`, { disabled: false }) : api.post(`/users/${a.u.id}/unlock`),
    onSuccess: async (_, a) => { await reload(); setMessage(a.gone === 'aktivieren' ? t('admin.saved') : t('admin.userUnlocked')) },
    gcTime: 0,
  })
  const confirm = (call: () => Promise<unknown>, text: string) => async () => { await call(); await reload(); setMessage(text) }

  return (
    <div className="flex flex-col gap-4">
      <Message text={message} />
      {list.isError && <Notice kind="error">{errorText(list.error)}</Notice>}
      {direkt.error && <Notice kind="error">{errorText(direkt.error)}</Notice>}
      {list.isPending && <Loading text={t('admin.loading')} />}
      {list.data?.length === 0 && <EmptyState text={t('admin.usersEmpty')} />}
      {list.data && list.data.length > 0 && (
        <Table id="benutzer-h" title={t('admin.userList')} header={COLUMNS.map((k) => t(k))}
          action={<Button kind="primary" onClick={() => open('new')}>{t('admin.createUser')}</Button>}>
          {list.data.map((b) => {
            const who = <>{' '}<span className="sr-only">{b.name || b.email}</span></>
            const status = b.disabled ? 'admin.stDisabled' : b.locked ? 'admin.stLocked' : 'admin.stActive'
            return (
              <tr key={b.id} className="border-t border-border">
                <RowHeader>{b.name || b.email}</RowHeader>
                <Cell>{b.email}</Cell>
                <Cell>{t(b.role === 'admin' ? 'admin.roleAdmin' : 'admin.roleViewer')}</Cell>
                <Cell>{t(b.kind === 'local' ? 'admin.kindLocal' : 'admin.kindOidc')}</Cell>
                <Cell>{b.totp_enabled ? t('admin.tfOn') : !b.enroll_until ? t('admin.tfOff')
                  : b.enroll_expired ? t('admin.tfExpired') : t('admin.tfDeadline', { time: instant(b.enroll_until) })}</Cell>
                <Cell><StatusBadge tone={b.disabled || b.locked ? 'warn' : 'ok'}>{t(status)}</StatusBadge></Cell>
                <Cell num>{b.last_login ? instant(b.last_login) : t('admin.neverSignedIn')}</Cell>
                <Cell>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => open('role', b)}>{t('admin.changeRole')}{who}</Button>
                    {b.disabled
                      ? <Button disabled={direkt.isPending} onClick={() => { setMessage(''); direkt.mutate({ u: b, gone: 'aktivieren' }) }}>{t('admin.enable')}{who}</Button>
                      : <Button onClick={() => open('disable', b)}>{t('admin.disable')}{who}</Button>}
                    {b.locked && <Button disabled={direkt.isPending} onClick={() => { setMessage(''); direkt.mutate({ u: b, gone: 'entsperren' }) }}>{t('admin.unlock')}{who}</Button>}
                    {b.kind === 'local' && <Button onClick={() => open('password', b)}>{t('admin.resetPassword')}{who}</Button>}
                    {b.kind === 'local' && <Button onClick={() => open('twoFactor', b)}>{t('admin.resetTwoFactor')}{who}</Button>}
                    <Button onClick={() => open('delete', b)}>{t('admin.delete')}{who}</Button>
                  </div>
                </Cell>
              </tr>
            )
          })}
        </Table>
      )}

      <Dialog title={t('admin.createUser')} isOpen={dialog?.kind === 'new'} onClose={close}>
        <CreateUser onCancel={close} onDone={done(t('admin.userCreated'))} />
      </Dialog>
      <Dialog title={t('admin.changeRoleTitle', { name: display })} isOpen={dialog?.kind === 'role'} onClose={close}>
        {u && <ChangeRole users={u} onCancel={close} onDone={done(t('admin.saved'))} />}
      </Dialog>
      <Dialog title={t('admin.resetPassword')} isOpen={dialog?.kind === 'password'} onClose={close}>
        {u && <SetPassword users={u} onCancel={close} onDone={done(t('admin.passwordReset'))} />}
      </Dialog>
      <Confirm title={t('admin.disableTitle')} text={t('admin.disableText', { name: display })} action={t('admin.disable')}
        isOpen={dialog?.kind === 'disable'} onClose={close}
        onConfirm={confirm(() => api.patch(`/users/${u!.id}`, { disabled: true }), t('admin.saved'))} />
      <Confirm title={t('admin.resetTwoFactorTitle')} text={t('admin.resetTwoFactorText', { name: display })} action={t('admin.resetTwoFactor')}
        isOpen={dialog?.kind === 'twoFactor'} onClose={close}
        onConfirm={confirm(() => api.post(`/users/${u!.id}/reset-2fa`), t('admin.twoFactorReset'))} />
      <Confirm title={t('admin.deleteTitle')} text={t('admin.deleteText', { name: display })} action={t('admin.delete')}
        isOpen={dialog?.kind === 'delete'} onClose={close}
        onConfirm={confirm(() => api.delete(`/users/${u!.id}`), t('admin.userDeleted'))} />
    </div>
  )
}
