import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../../api/client'
import type { StatusEntry, StatusPageSettings } from '../../api/types'
import { t } from '../../strings/en'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { Loading } from '../../ui/Loading'
import { errorText } from '../../ui/Messages'
import { Notice } from '../../ui/Notice'
import { Setting } from '../../ui/Setting'
import { Checkbox } from '../alerts/fields'
import { toggle } from './form'
import { GroupsEditor, type GroupForm } from './Groups'
import { useStatus } from './Status'

interface Form { public: boolean; title: string; servers: Set<number>; checks: Set<number>; groups: GroupForm[] }

function Pick({ label, entries, selected, onChange }: { label: string; entries: StatusEntry[]; selected: Set<number>; onChange: (s: Set<number>) => void }) {
  if (entries.length === 0) return null
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="p-0 text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-4">
        {entries.map((e) => e.id !== undefined && (
          <Checkbox key={e.id} label={e.name} checked={selected.has(e.id)} onChange={() => onChange(toggle(selected, e.id!))} />
        ))}
      </div>
    </fieldset>
  )
}

// Administration, second tab: whether the page is public, what it shows and the groups; one form with one save button.
export function PublicPage() {
  const client = useQueryClient()
  const page = useStatus() // names of the servers and checks to choose from
  const settings = useQuery({ queryKey: ['status-page'], queryFn: () => api.get<StatusPageSettings>('/status-page') })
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
  const p = page.data
  return (
    <>
      {page.isError && <Notice kind="error">{t('statusPage.error')}</Notice>}
      {settings.isError && <Notice kind="error">{errorText(settings.error)}</Notice>}
      {(page.isPending || settings.isPending) && <Loading text={t('statusPage.loading')} />}
      {p && form && (
        <form onSubmit={submit} className="flex flex-col gap-6">
          <Setting title={t('statusPage.publicTitle')} text={t('statusPage.publicIntro')}>
            <Checkbox label={t('statusPage.publicOn')} checked={form.public} onChange={(v) => setForm({ ...form, public: v })} />
            <Field label={t('statusPage.pageTitle')} value={form.title} maxLength={80} required
              onChange={(e) => setForm({ ...form, title: e.target.value })} />
            {s?.public && <p className="m-0 text-sm">{t('statusPage.link', { url: `${location.origin}/public/status` })}</p>}
          </Setting>
          <Setting title={t('statusPage.shownTitle')} text={t('statusPage.shownIntro')}>
            {p.servers.length + p.checks.length === 0 && <p className="m-0 text-muted">{t('statusPage.empty')}</p>}
            <Pick label={t('statusPage.servers')} entries={p.servers} selected={form.servers} onChange={(v) => setForm({ ...form, servers: v })} />
            <Pick label={t('statusPage.checks')} entries={p.checks} selected={form.checks} onChange={(v) => setForm({ ...form, checks: v })} />
          </Setting>
          <Setting title={t('statusPage.groupsTitle')} text={t('statusPage.groupsIntro')}>
            <GroupsEditor groups={form.groups} servers={p.servers} checks={p.checks} onChange={(g) => setForm({ ...form, groups: g })} />
          </Setting>
          {save.isError && <Notice kind="error">{save.error instanceof ApiError ? save.error.detail : String(save.error)}</Notice>}
          {save.isSuccess && <p role="status" className="m-0 text-sm text-ok-text">{t('statusPage.saved')}</p>}
          <div><Button kind="primary" type="submit" disabled={save.isPending}>{t('statusPage.save')}</Button></div>
        </form>
      )}
    </>
  )
}
