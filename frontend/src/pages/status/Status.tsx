import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { StatusPage } from '../../api/types'
import { t } from '../../strings/en'
import { EmptyState } from '../../ui/EmptyState'
import { Explanation } from '../../ui/Explanation'
import { Loading } from '../../ui/Loading'
import { Notice } from '../../ui/Notice'
import { Entries, Overall } from './StatusView'

export const useStatus = () => useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusPage>('/status'), refetchInterval: 60_000 })

// Administration, first tab: all servers and checks with their state, read only. What others see is set in PublicPage.
export function Status() {
  const page = useStatus()
  const p = page.data
  const groups = p?.groups ?? []
  return (
    <>
      <Explanation title={t('statusPage.explanationTitle')}>{t('statusPage.explanation')}</Explanation>
      {page.isError && <Notice kind="error">{t('statusPage.error')}</Notice>}
      {page.isPending && <Loading text={t('statusPage.loading')} />}
      {p && (
        <>
          <Overall page={p} />
          {p.servers.length + p.checks.length === 0 && <EmptyState text={t('statusPage.empty')} />}
          {groups.length > 0 && <Entries id="status-groups-h" title={t('statusPage.groups')} entries={groups} days={p.days} />}
          {p.servers.length > 0 && <Entries id="status-servers-h" title={t('statusPage.servers')} entries={p.servers} days={p.days} />}
          {p.checks.length > 0 && <Entries id="status-checks-h" title={t('statusPage.checks')} entries={p.checks} days={p.days} />}
        </>
      )}
    </>
  )
}
