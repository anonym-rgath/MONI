import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ApiError, api } from '../../api/client'
import type { StatusPage } from '../../api/types'
import { t } from '../../strings/en'
import { Loading } from '../../ui/Loading'
import { Notice } from '../../ui/Notice'
import { Entries, Overall } from './StatusView'

const time = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

// The public page without sign-in and without the app frame: only what an admin picked, by name.
export function PublicStatus() {
  const page = useQuery({
    queryKey: ['status', 'public'],
    queryFn: () => api.get<StatusPage>('/status/public'),
    refetchInterval: 60_000,
    retry: false,
  })
  const p = page.data
  useEffect(() => { document.title = p?.title ?? t('statusPage.title') }, [p?.title])
  const closed = page.error instanceof ApiError && page.error.status === 404
  return (
    <main id="main" className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-10">
      {page.isPending && <Loading text={t('statusPage.loading')} />}
      {closed && <Notice>{t('statusPage.notPublic')}</Notice>}
      {page.isError && !closed && <Notice kind="error">{t('statusPage.publicError')}</Notice>}
      {p && !page.isError && ( // after a failed refresh the old data stays cached: never show it then
        <>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">{p.title}</h1>
          <Overall page={p} />
          {(p.groups?.length ?? 0) > 0 && <Entries id="public-groups-h" title={t('statusPage.groups')} entries={p.groups!} days={p.days} />}
          {p.servers.length > 0 && <Entries id="public-servers-h" title={t('statusPage.servers')} entries={p.servers} days={p.days} />}
          {p.checks.length > 0 && <Entries id="public-checks-h" title={t('statusPage.checks')} entries={p.checks} days={p.days} />}
          <p className="m-0 text-sm text-muted">{t('statusPage.updated', { time: time(p.updated_at) })}</p>
        </>
      )}
    </main>
  )
}
