import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys } from '../../api/queries'
import { api } from '../../api/client'
import type { Server } from '../../api/types'
import { t } from '../../strings/en'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText, Confirm } from '../../ui/Messages'
import { local } from '../../ui/Time'
import { MuteDialog } from './MuteDialog'

// Admins only (the caller checks the role). Results go as text to onMessage (role="status" on the page).
export function Actions({ server, muted, onMessage }: { server: Server; muted: boolean; onMessage: (text: string) => void }) {
  const qc = useQueryClient()
  const [muteOpen, setMuteOpen] = useState(false)
  const [unmuteMode, setUnmuteMode] = useState(false)
  const fresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.singleServer(server.id), exact: true }),
    qc.invalidateQueries({ queryKey: queryKeys.server, exact: true }),
  ])

  const unmute = useMutation({
    mutationFn: () => api.delete(`/servers/${server.id}/mute`),
    onSuccess: async () => { await fresh(); onMessage(t('server.unmuted')) },
  })
  const mute = useMutation({
    mutationFn: (enabled: boolean) => api.patch(`/servers/${server.id}`, { enabled }),
    onSuccess: async (_, enabled) => { await fresh(); onMessage(t(enabled ? 'server.enabledMessage' : 'server.disabledMessage')) },
  })
  const error = unmuteMode ? unmute.error : (unmute.error ?? mute.error)

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <div className="flex flex-wrap gap-2">
        {server.enabled && (muted
          ? <Button disabled={unmute.isPending} onClick={() => unmute.mutate()}>{t('server.unmute')}</Button>
          : <Button onClick={() => setMuteOpen(true)}>{t('server.mute')}</Button>)}
        {server.enabled
          ? <Button onClick={() => setUnmuteMode(true)}>{t('server.disable')}</Button>
          : <Button disabled={mute.isPending} onClick={() => mute.mutate(true)}>{t('server.enable')}</Button>}
      </div>
      {error && <Notice kind="error">{errorText(error)}</Notice>}

      <MuteDialog serverId={server.id} isOpen={muteOpen} onClose={() => setMuteOpen(false)}
        onSuccess={(bis) => { setMuteOpen(false); onMessage(t('server.mutedUntil', { time: local(bis, Date.now()) })) }} />
      <Confirm title={t('server.disableTitle')} text={t('server.disableText', { name: server.name })} action={t('server.disable')}
        isOpen={unmuteMode} onClose={() => setUnmuteMode(false)} onConfirm={async () => { await mute.mutateAsync(false) }} />
    </div>
  )
}
