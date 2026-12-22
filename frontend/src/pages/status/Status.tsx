import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../../api/client'
import type { StatusPage, StatusPageSettings } from '../../api/types'
import { useSession } from '../../auth/Session'
import { t } from '../../strings/en'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Field } from '../../ui/Field'
import { Loading } from '../../ui/Loading'
import { Notice } from '../../ui/Notice'
import { PageHeader } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { Checkbox } from '../alerts/fields'
import { Entries, Overall } from './StatusView'
import { GroupsEditor, type GroupForm } from './Groups'
import { StatusSwitch } from './StatusSwitch'

interface Form { public: boolean; title: string; servers: Set<number>; checks: Set<number>; groups: GroupForm[] }

const toggle = (set: Set<number>, id: number) => {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}

// Signed-in view of all servers and checks; admins also pick what the public page shows and switch it on.
export function Status() {
  useTitle(t('statusPage.title'))
  const { user, statusPage } = useSession()
  const admin = user?.role === 'admin'
  const client = useQueryClient()
  const page = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusPage>('/status'), enabled: statusPage, refetchInterval: 60_000 })
  const settings = useQuery({ queryKey: ['status-page'], queryFn: () => api.get<StatusPageSettings>('/status-page'), enabled: admin })
  // the form starts from the stored settings until the admin changes something
  const [edited, setForm] = useState<Form | null>(null)
  const s = settings.data
  const form: Form | null = edited ?? (s ? {
    public: s.public, title: s.title, servers: new Set(s.servers), checks: new Set(s.checks),
    groups: (s.groups ?? []).map((g) => ({ ...g, servers: new Set(g.servers), checks: new Set(g.checks) })),
  } : null)
  const save = useMutation({
    mutationFn: (f: Form) => api.put<StatusPageSettings>('/status-page', {
      public: f.public, title: f.title, servers: [...f.servers], checks: [...f.checks],
      groups: f.groups.map((g) => ({ ...g, name: g.name.trim(), servers: [...g.servers], checks: [...g.checks] })),
    }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['status'] }); void client.invalidateQueries({ queryKey: ['status-page'] }); setForm(null) },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (form) save.mutate(form)
  }
  // the error covers an open page whose session data is older than the switch
  const off = !statusPage || (page.error instanceof ApiError && page.error.code === 'status_page_off')
  const p = off ? undefined : page.data
  const editing = !off && admin && form !== null
  const groups = p?.groups ?? []
  const publicUrl = `${location.origin}/public/status`
  return (
    <>
      <PageHeader title={t('statusPage.title')} />
      <p className="m-0 max-w-3xl text-sm text-muted">{t('statusPage.intro')}</p>
      {off && <Notice>{t('statusPage.off')}</Notice>}
      {page.isError && !off && <Notice kind="error">{t('statusPage.error')}</Notice>}
      {page.isPending && !off && <Loading text={t('statusPage.loading')} />}
      {p && (
        <>
          <Overall page={p} />
          {p.servers.length + p.checks.length === 0 && <EmptyState text={t('statusPage.empty')} />}
          {groups.length > 0 && (
            <Entries id="status-groups-h" title={t('statusPage.groups')} entries={groups} days={p.days} />
          )}
          {p.servers.length > 0 && (
            <Entries id="status-servers-h" title={t('statusPage.servers')} entries={p.servers} days={p.days}
              pick={editing ? { selected: form.servers, toggle: (id) => setForm({ ...form, servers: toggle(form.servers, id) }) } : undefined} />
          )}
          {p.checks.length > 0 && (
            <Entries id="status-checks-h" title={t('statusPage.checks')} entries={p.checks} days={p.days}
              pick={editing ? { selected: form.checks, toggle: (id) => setForm({ ...form, checks: toggle(form.checks, id) }) } : undefined} />
          )}
        </>
      )}
      {editing && (
        <form onSubmit={submit} className="card flex max-w-3xl flex-col gap-3 p-4">
          <h2 className="m-0 text-title font-semibold tracking-tight">{t('statusPage.publicTitle')}</h2>
          <p className="m-0 text-sm text-muted">{t('statusPage.publicIntro')}</p>
          <Checkbox label={t('statusPage.publicOn')} checked={form.public} onChange={(v) => setForm({ ...form, public: v })} />
          <Field label={t('statusPage.pageTitle')} value={form.title} maxLength={80} required
            onChange={(e) => setForm({ ...form, title: e.target.value })} />
          {settings.data?.public && <p className="m-0 text-sm">{t('statusPage.link', { url: publicUrl })}</p>}
          {p && <GroupsEditor groups={form.groups} servers={p.servers} checks={p.checks} onChange={(g) => setForm({ ...form, groups: g })} />}
          {save.isError && <Notice kind="error">{save.error instanceof ApiError ? save.error.detail : String(save.error)}</Notice>}
          {save.isSuccess && <p role="status" className="m-0 text-sm text-ok-text">{t('statusPage.saved')}</p>}
          <div><Button kind="primary" type="submit" disabled={save.isPending}>{t('statusPage.save')}</Button></div>
        </form>
      )}
      {admin && <StatusSwitch />}
    </>
  )
}
