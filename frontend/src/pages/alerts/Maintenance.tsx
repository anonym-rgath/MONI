import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../../api/client'
import { queryKeys, useMaintenance, useServer } from '../../api/queries'
import type { MaintenanceWindow, Server } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t, type StringKey } from '../../strings/en'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Loading } from '../../ui/Loading'
import { Confirm, Message, errorText } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { StatusBadge } from '../../ui/StatusBadge'
import { allTags } from '../../ui/tags'
import { useTitle } from '../../ui/useTitle'
import { useLeaving } from '../../ui/useLeaving'
import { Checkbox, Selection } from './fields'

const DAYS: StringKey[] = ['alerts.dayMon', 'alerts.dayTue', 'alerts.dayWed', 'alerts.dayThu', 'alerts.dayFri', 'alerts.daySat', 'alerts.daySun']
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

function zones(current: string): string[] {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return [...new Set(['UTC', current, ...list])].sort()
}

export function scopeText(w: { server_id: number | null; tag: string | null }, servers: Server[]): string {
  if (w.tag) return t('alerts.scopeTag', { tag: w.tag })
  if (w.server_id == null) return t('alerts.allServersLower')
  return servers.find((s) => s.id === w.server_id)?.name ?? t('alerts.serverNumber', { id: w.server_id })
}

export function scheduleText(w: MaintenanceWindow): string {
  const days = w.weekdays.length === 7 ? t('alerts.everyDay') : w.weekdays.map((d) => t(DAYS[d]!)).join(', ')
  return t('alerts.mwSchedule', { days, start: w.start, minutes: w.duration_minutes, zone: w.timezone })
}

function WindowForm({ window: w, onDone }: { window: MaintenanceWindow | null; onDone: () => void }) {
  const qc = useQueryClient()
  const servers = useServer().data ?? []
  const tags = allTags(servers)
  const [name, setName] = useState(w?.name ?? '')
  const [days, setDays] = useState<number[]>(w?.weekdays ?? [6])
  const [start, setStart] = useState(w?.start ?? '02:00')
  const [minutes, setMinutes] = useState(String(w?.duration_minutes ?? 60))
  const [zone, setZone] = useState(w?.timezone ?? browserZone())
  const [scope, setScope] = useState(w?.server_id != null ? `s:${w.server_id}` : w?.tag ? `t:${w.tag}` : '')
  const [active, setActive] = useState(w?.enabled ?? true)

  async function send() {
    const body = {
      name: name.trim(), weekdays: days, start, duration_minutes: Number(minutes), timezone: zone,
      server_id: scope.startsWith('s:') ? Number(scope.slice(2)) : null, tag: scope.startsWith('t:') ? scope.slice(2) : null, enabled: active,
    }
    if (w) await api.patch(`/maintenance-windows/${w.id}`, body)
    else await api.post('/maintenance-windows', body)
    await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.maintenance }), qc.invalidateQueries({ queryKey: queryKeys.alerts })])
    onDone()
  }
  const toggle = (d: number, on: boolean) => setDays((cur) => (on ? [...cur, d] : cur.filter((x) => x !== d)).sort())

  return (
    <Form onSubmit={send} submit={t('alerts.save')}>
      <Field label={t('alerts.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1.5 text-sm font-medium">{t('alerts.mwDays')}</legend>
        <div className="flex flex-wrap gap-x-4">
          {DAYS.map((key, d) => <Checkbox key={key} label={t(key)} checked={days.includes(d)} onChange={(on) => toggle(d, on)} />)}
        </div>
      </fieldset>
      <Field label={t('alerts.mwStart')} type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
      <Field label={t('alerts.mwDuration')} notice={t('alerts.mwDurationHint')} type="number" min={1} max={1440} value={minutes} onChange={(e) => setMinutes(e.target.value)} required />
      <Selection label={t('alerts.mwZone')} value={zone} onChange={(e) => setZone(e.target.value)}>
        {zones(zone).map((z) => <option key={z} value={z}>{z}</option>)}
      </Selection>
      <Selection label={t('alerts.fServer')} value={scope} onChange={(e) => setScope(e.target.value)}>
        <option value="">{t('alerts.allServers')}</option>
        <optgroup label={t('alerts.scopeServers')}>
          {servers.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.name}</option>)}
        </optgroup>
        {tags.length > 0 && <optgroup label={t('alerts.scopeTags')}>
          {tags.map((tag) => <option key={tag} value={`t:${tag}`}>{t('alerts.scopeTag', { tag })}</option>)}
        </optgroup>}
      </Selection>
      <Checkbox label={t('alerts.fActive')} checked={active} onChange={setActive} />
    </Form>
  )
}

export function Maintenance() {
  useTitle(t('pages.maintenance'))
  const qc = useQueryClient()
  const isAdmin = useSession().user?.role === 'admin'
  const windows = useMaintenance()
  const servers = useServer().data ?? []
  const [editing, setEditing] = useState<MaintenanceWindow | 'new' | null>(null)
  const [deleting, setDeleting] = useState<MaintenanceWindow | null>(null)
  const [message, setMessage] = useState('')
  const { leave, entry } = useLeaving(() => qc.invalidateQueries({ queryKey: queryKeys.maintenance }))
  async function remove(w: MaintenanceWindow) {
    await api.delete(`/maintenance-windows/${w.id}`)
    leave(w.id)
    setMessage(t('alerts.mwDeleted', { name: w.name }))
  }

  return (
    <section aria-labelledby="mw-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="mw-h" className="m-0 text-title font-semibold tracking-tight">{t('alerts.mwTitle')}</h2>
        {isAdmin && <Button kind="primary" onClick={() => { setMessage(''); setEditing('new') }}>{t('alerts.mwCreate')}</Button>}
      </div>
      <p className="m-0 text-muted">{t('alerts.mwIntro')}</p>
      <Message sticky text={message} />
      {windows.isError && <Notice kind="error">{errorText(windows.error)}</Notice>}
      {windows.isPending && <Loading text={t('alerts.loading')} />}
      {windows.data?.length === 0 && <EmptyState text={t('alerts.mwEmpty')} />}
      {windows.data && windows.data.length > 0 && <ul className="m-0 flex list-none flex-col card p-2">
        {windows.data.map((w) => (
          <li key={w.id} {...entry(w.id)} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-3 py-3.5 first:border-t-0">
            <span className="min-w-24">
              {w.active ? <StatusBadge tone="warn">{t('alerts.mwActive')}</StatusBadge>
                : <StatusBadge tone="neutral">{t(w.enabled ? 'alerts.mwWaiting' : 'alerts.channelDisabled')}</StatusBadge>}
            </span>
            <div className="flex min-w-60 flex-1 flex-col gap-0.5">
              <span className="font-medium">{w.name}</span>
              <span className="text-sm text-muted">{scheduleText(w)}{t('alerts.separator')}{scopeText(w, servers)}</span>
            </div>
            {isAdmin && <div className="flex flex-wrap gap-2">
              <Button onClick={() => { setMessage(''); setEditing(w) }}>{t('alerts.edit')}<span className="sr-only"> {w.name}</span></Button>
              <Button onClick={() => { setMessage(''); setDeleting(w) }}>{t('alerts.delete')}<span className="sr-only"> {w.name}</span></Button>
            </div>}
          </li>
        ))}
      </ul>}
      <Dialog title={t(editing === 'new' ? 'alerts.mwCreate' : 'alerts.mwEdit')} isOpen={editing !== null} onClose={() => setEditing(null)}>
        {editing && <WindowForm window={editing === 'new' ? null : editing} onDone={() => { setEditing(null); setMessage(t('alerts.saved')) }} />}
        <Button onClick={() => setEditing(null)}>{t('alerts.cancel')}</Button>
      </Dialog>
      <Confirm title={t('alerts.mwDeleteTitle')} text={deleting ? t('alerts.mwDeleteText', { name: deleting.name }) : ''} action={t('alerts.delete')}
        isOpen={deleting !== null} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting!)} />
    </section>
  )
}
