import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { StatusPageSettings } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t } from '../../strings/en'
import { errorText, Message } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { Checkbox } from '../alerts/fields'

// Switches the whole status page on or off, at once. Shown on the page itself and under Administration, Configuration,
// because the menu entry is gone while the page is off.
export function StatusSwitch() {
  const client = useQueryClient()
  const { statusPage } = useSession()
  const [message, setMessage] = useState('')
  const save = useMutation({
    mutationFn: async (enabled: boolean) => {
      const stored = await api.get<StatusPageSettings>('/status-page') // fresh: the other settings must stay as they are
      return api.put<StatusPageSettings>('/status-page', { ...stored, enabled })
    },
    onMutate: () => setMessage(''),
    onSuccess: async (s) => {
      await client.invalidateQueries({ queryKey: queryKeys.session }) // carries the state for the menu
      void client.invalidateQueries({ queryKey: ['status'] })
      void client.invalidateQueries({ queryKey: ['status-page'] })
      setMessage(t(s.enabled ? 'statusPage.switchedOn' : 'statusPage.switchedOff'))
    },
  })
  return (
    <section aria-labelledby="status-switch-h" className="card flex max-w-3xl flex-col gap-2 p-4">
      <h2 id="status-switch-h" className="m-0 text-title font-semibold tracking-tight">{t('statusPage.switchTitle')}</h2>
      <p className="m-0 text-sm text-muted">{t('statusPage.switchText')}</p>
      {save.error && <Notice kind="error">{errorText(save.error)}</Notice>}
      <Checkbox label={t('statusPage.switchLabel')} checked={save.isPending ? save.variables : statusPage}
        onChange={(v) => { if (!save.isPending) save.mutate(v) }} />
      <Message text={message} />
    </section>
  )
}
