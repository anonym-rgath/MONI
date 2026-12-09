import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useOidcConfig } from '../../api/queries'
import { api } from '../../api/client'
import { useSession } from '../../auth/Session'
import type { ApiRole, Users } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { Selection } from '../alerts/fields'

function Roles({ value, onChange }: { value: ApiRole; onChange: (r: ApiRole) => void }) {
  return (
    <Selection label={t('admin.fRole')} value={value} onChange={(e) => onChange(e.target.value as ApiRole)}>
      <option value="viewer">{t('admin.roleViewer')}</option>
      <option value="admin">{t('admin.roleAdmin')}</option>
    </Selection>
  )
}

// initial password only for local accounts, SSO provider only for OIDC accounts (N2); the role starts with the lower permission.
export function CreateUser({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<ApiRole>('viewer')
  const [account, setAccount] = useState<'local' | 'oidc'>('local')
  const [password, setPassword] = useState('')
  const providerList = useOidcConfig().data?.providers ?? []
  const [selected, setSelected] = useState('')
  const provider = selected || (providerList.length === 1 ? (providerList[0]?.id ?? '') : '')
  async function send() {
    await api.post('/users', { email: email.trim(), name: name.trim(), role, kind: account,
      ...(account === 'local' ? { password } : { oidc_provider: provider }) })
    await qc.invalidateQueries({ queryKey: queryKeys.users })
    onDone()
  }
  return (
    <>
      <Form onSubmit={send} submit={t('admin.createUser')}>
        <Field label={t('admin.fEmail')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
        <Field label={t('admin.fName')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <Roles value={role} onChange={setRole} />
        <Selection label={t('admin.fAccount')} value={account} onChange={(e) => setAccount(e.target.value as 'local' | 'oidc')}>
          <option value="local">{t('admin.kindLocal')}</option>
          <option value="oidc">{t('admin.kindOidc')}</option>
        </Selection>
        {account === 'local' && <Field label={t('admin.fPassword')} notice={t('admin.fPasswordHint')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />}
        {account === 'oidc' && providerList.length === 0 && <Notice kind="error">{t('admin.noProvider')}</Notice>}
        {account === 'oidc' && (
          <Selection label={t('admin.fProvider')} notice={t('admin.fProviderHint')} value={provider} onChange={(e) => setSelected(e.target.value)} required>
            {providerList.length !== 1 && <option value="">{t('admin.chooseProvider')}</option>}
            {providerList.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </Selection>
        )}
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}

export function ChangeRole({ users, onDone, onCancel }: { users: Users; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const { user } = useSession()
  const [role, setRole] = useState<ApiRole>(users.role)
  async function send() {
    if (role !== users.role) {
      await api.patch(`/users/${users.id}`, { role })
      await qc.invalidateQueries({ queryKey: queryKeys.users })
      if (users.id === user?.id) await qc.invalidateQueries({ queryKey: queryKeys.session }) // own role: adjust navigation and permissions at once
    }
    onDone()
  }
  return (
    <>
      <Form onSubmit={send} submit={t('admin.save')}>
        <Roles value={role} onChange={setRole} />
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}

export function SetPassword({ users, onDone, onCancel }: { users: Users; onDone: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState('')
  async function send() {
    await api.post(`/users/${users.id}/password`, { password })
    onDone()
  }
  return (
    <>
      <p className="m-0">{t('admin.resetPasswordText', { name: users.name || users.email })}</p>
      <Form onSubmit={send} submit={t('admin.resetPassword')}>
        <Field label={t('admin.fPasswordNew')} notice={t('admin.fPasswordHint')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}
