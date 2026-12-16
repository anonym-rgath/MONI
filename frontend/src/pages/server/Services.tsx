import type { Snapshot } from '../../api/types'
import { t } from '../../strings/en'
import { EmptyState } from '../../ui/EmptyState'
import { StatusBadge } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'

// Services and processes the agent watches (MONI_WATCH_SERVICES, MONI_WATCH_PROCESSES); the state always as text.
export function Services({ snapshot }: { snapshot: Snapshot | undefined }) {
  const services = snapshot?.host?.services ?? []
  const processes = snapshot?.host?.watched_processes ?? []
  if (services.length === 0 && processes.length === 0) return <EmptyState text={t('server.noServices')} />
  return (
    <>
      {services.length > 0 && (
        <Table id="services-h" title={t('server.services')} header={[t('server.service'), t('server.state')]}>
          {services.map((s, i) => (
            <tr key={`${s.name}-${i}`} className="border-b border-border last:border-0">
              <RowHeader>{s.name ?? ''}</RowHeader>
              <Cell>{s.running ? <StatusBadge tone="ok">{t('server.running')}</StatusBadge> : <StatusBadge tone="crit">{t('server.stopped')}</StatusBadge>}</Cell>
            </tr>
          ))}
        </Table>
      )}
      {processes.length > 0 && (
        <Table id="processes-h" title={t('server.watchedProcesses')} header={[t('server.process'), t('server.processCount')]}>
          {processes.map((p, i) => (
            <tr key={`${p.name}-${i}`} className="border-b border-border last:border-0">
              <RowHeader>{p.name ?? ''}</RowHeader>
              <Cell num>{p.count === 0 ? <StatusBadge tone="crit">{t('server.noProcess')}</StatusBadge> : String(p.count ?? '–')}</Cell>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}
