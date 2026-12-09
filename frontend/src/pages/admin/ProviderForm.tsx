import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { OidcProvider } from '../../api/types'
import { t } from '../../strings/en'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Button } from '../../ui/Button'

// The ID comes from the URL (PUT creates or changes), so there is an input only when creating. An empty secret is not sent (D5): the API keeps the old one.
export function ProviderForm({ provider, onDone, onCancel }: { provider: OidcProvider | null; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient()
  const [identifier, setIdentifier] = useState('')
  const [issuer, setIssuer] = useState(provider?.issuer ?? '')
  const [clientId, setClientId] = useState(provider?.client_id ?? '')
  const [secret, setSecret] = useState('')
  const [label, setLabel] = useState(provider?.label ?? '')

  async function send() {
    const id = provider?.id ?? identifier.trim()
    await api.put(`/auth/oidc/providers/${id}`, { issuer: issuer.trim(), client_id: clientId.trim(), ...(secret && { client_secret: secret }), ...(label.trim() && { label: label.trim() }) })
    await qc.invalidateQueries({ queryKey: queryKeys.oidcConfig })
    onDone()
  }

  return (
    <>
      <Form onSubmit={send} submit={t('admin.save')}>
        {!provider && <Field label={t('admin.fId')} notice={t('admin.fIdHint')} value={identifier} onChange={(e) => setIdentifier(e.target.value)} required maxLength={32} pattern="[a-z0-9\-]{1,32}" autoComplete="off" spellCheck={false} />}
        <Field label={t('admin.fIssuer')} value={issuer} onChange={(e) => setIssuer(e.target.value)} required inputMode="url" autoComplete="off" spellCheck={false} />
        <Field label={t('admin.fClientId')} value={clientId} onChange={(e) => setClientId(e.target.value)} required autoComplete="off" spellCheck={false} />
        <Field label={t('admin.fSecret')} notice={t(provider ? 'admin.fSecretEdit' : 'admin.fSecretNew')} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} required={!provider} autoComplete="new-password" />
        <Field label={t('admin.fLabel')} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} />
      </Form>
      <Button onClick={onCancel}>{t('admin.cancel')}</Button>
    </>
  )
}
