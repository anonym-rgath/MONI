import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useTwoFactorPolicy } from '../../api/queries'
import { api } from '../../api/client'
import { t } from '../../strings/en'
import { errorText, Message } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { Setting } from '../../ui/Setting'
import { Switch } from '../../ui/Switch'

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
    <Setting title={t('admin.policyTitle')} text={t('admin.policyText')}>
      {error && <Notice kind="error">{errorText(error)}</Notice>}
      {policy.data && (
        <Switch label={t('admin.policyLabel')} checked={save.isPending ? save.variables : policy.data.required}
          onChange={(v) => { if (!save.isPending) save.mutate(v) }} />
      )}
      <Message text={message} />
    </Setting>
  )
}
