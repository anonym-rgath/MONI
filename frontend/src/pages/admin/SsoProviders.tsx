import { useQueryClient } from '@tanstack/react-query'
import { useState, type ComponentProps } from 'react'
import { queryKeys, useOidcConfig } from '../../api/queries'
import { api } from '../../api/client'
import type { OidcProvider } from '../../api/types'
import { t } from '../../strings/en'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Message, Confirm } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { useLeaving } from '../../ui/useLeaving'
import { ProviderForm } from './ProviderForm'

const redirectUri = (base: string, id: string) => `${base}/api/v1/auth/oidc/callback/${id}`

function PublicUrl({ value, onSaved }: { value: string; onSaved: () => void }) {
  const qc = useQueryClient()
  const [url, setUrl] = useState(value)
  async function send() {
    await api.put('/auth/oidc/public-url', { public_url: url.trim() })
    await qc.invalidateQueries({ queryKey: queryKeys.oidcConfig })
    onSaved()
  }
  return (
    <section aria-labelledby="public-url-h" className="flex max-w-xl flex-col gap-3">
      <h2 id="public-url-h" className="m-0 text-title font-semibold tracking-tight">{t('admin.publicUrlTitle')}</h2>
      <Form onSubmit={send} submit={t('admin.savePublicUrl')}>
        <Field label={t('admin.fPublicUrl')} notice={t('admin.fPublicUrlHint')} value={url} onChange={(e) => setUrl(e.target.value)} required inputMode="url" autoComplete="off" spellCheck={false} />
      </Form>
    </section>
  )
}

function Card({ a, base, entry, onEdit, onDelete, onMessage }: { a: OidcProvider; base: string | null; entry: ComponentProps<'li'>; onEdit: () => void; onDelete: () => void; onMessage: (text: string) => void }) {
  const uri = base ? redirectUri(base, a.id) : null
  async function copy() {
    try {
      await navigator.clipboard.writeText(uri ?? '')
      onMessage(t('admin.copied'))
    } catch {
      onMessage(t('admin.copyUnavailable')) // missing API or denied permission
    }
  }
  return (
    <li {...entry} className="flex flex-col gap-3 card px-5 py-4.5">
      <h3 className="m-0 text-base font-medium">{a.label}</h3>
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted">{t('admin.fId')}</dt><dd className="code m-0">{a.id}</dd>
        <dt className="text-muted">{t('admin.fIssuer')}</dt><dd className="code m-0 break-all">{a.issuer}</dd>
        <dt className="text-muted">{t('admin.fClientId')}</dt><dd className="code m-0 break-all">{a.client_id}</dd>
        <dt className="text-muted">{t('admin.redirectUri')}</dt>
        <dd className="code m-0 break-all">{uri ?? t('admin.redirectMissing')}</dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        {uri && <Button onClick={() => void copy()}>{t('admin.copy')}{' '}<span className="sr-only">{a.label}</span></Button>}
        <Button onClick={onEdit}>{t('admin.editProvider')}{' '}<span className="sr-only">{a.label}</span></Button>
        <Button onClick={onDelete}>{t('admin.delete')}{' '}<span className="sr-only">{a.label}</span></Button>
      </div>
    </li>
  )
}

export function SsoProviders() {
  const qc = useQueryClient()
  const config = useOidcConfig()
  const [editing, setEditing] = useState<OidcProvider | 'new' | null>(null)
  const [deleting, setDeleting] = useState<OidcProvider | null>(null)
  const [message, setMessage] = useState('')
  const { leave, entry } = useLeaving(() => qc.invalidateQueries({ queryKey: queryKeys.oidcConfig }))
  const base = config.data?.public_url ?? null

  return (
    <div className="flex flex-col gap-6">
      <Message sticky text={message} />
      {config.isError && <Notice kind="error">{errorText(config.error)}</Notice>}
      {config.isPending && <Loading text={t('admin.loading')} />}
      {config.data && (
        <>
          <PublicUrl value={config.data.public_url ?? ''} onSaved={() => setMessage(t('admin.publicUrlSaved'))} />
          <section aria-labelledby="anbieter-h" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="anbieter-h" className="m-0 text-title font-semibold tracking-tight">{t('admin.providersTitle')}</h2>
              <Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('admin.createProvider')}</Button>
            </div>
            {config.data.providers.length === 0 && <EmptyState text={t('admin.providersEmpty')} />}
            <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))] gap-4 p-0">
              {config.data.providers.map((a) => (
                <Card key={a.id} a={a} entry={entry(a.id)} base={base} onMessage={setMessage} onEdit={() => { setMessage(''); setEditing(a) }} onDelete={() => { setMessage(''); setDeleting(a) }} />
              ))}
            </ul>
          </section>
        </>
      )}

      <Dialog title={t(editing === 'new' ? 'admin.createProvider' : 'admin.editProviderTitle')} isOpen={editing !== null} onClose={() => setEditing(null)}>
        {editing && <ProviderForm provider={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); setMessage(t('admin.saved')) }} />}
      </Dialog>
      <Confirm title={t('admin.deleteProviderTitle')} text={deleting ? t('admin.deleteProviderText', { name: deleting.label }) : ''} action={t('admin.delete')}
        isOpen={deleting !== null} onClose={() => setDeleting(null)}
        onConfirm={async () => { await api.delete(`/auth/oidc/providers/${deleting!.id}`); leave(deleting!.id); setMessage(t('admin.providerDeleted', { name: deleting!.label })) }} />
    </div>
  )
}
