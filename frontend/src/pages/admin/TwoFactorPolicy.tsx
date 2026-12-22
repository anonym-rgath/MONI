import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useTwoFactorPolicy } from '../../api/queries'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { errorText, Message } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { Checkbox } from '../alerts/fields'

// Saves at once: turning it on only affects later sign-ins and can be undone the same way.
export function TwoFactorPolicy() {
  const qc = useQueryClient()
  const policy = useTwoFactorPolicy()
  const [message, setMessage] = useState('')
  const save = useMutation({
    mutationFn: (required: boolean) => api.put<{ required: boolean }>('/two-factor-policy', { required }),
    onMutate: () => setMessage(''),
    onSuccess: (r) => {
      qc.setQueryData(queryKeys.twoFactorPolicy, r)
      setMessage(t(r.required ? 'admin.policyOn' : 'admin.policyOff'))
    },
  })
  const error = policy.error ?? save.error
  return (
    <section aria-labelledby="two-factor-policy-h" className="card flex max-w-3xl flex-col gap-2 p-5">
      <h2 id="two-factor-policy-h" className="m-0 text-title font-semibold tracking-tight">{t('admin.policyTitle')}</h2>
      <p className="m-0 text-sm text-muted">{t('admin.policyText')}</p>
      {error && <Notice kind="error">{errorText(error)}</Notice>}
      {policy.data && (
        <Checkbox label={t('admin.policyLabel')} checked={save.isPending ? save.variables : policy.data.required}
          onChange={(v) => { if (!save.isPending) save.mutate(v) }} />
      )}
      <Message text={message} />
    </section>
  )
}
