import type { Snapshot } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { EmptyState } from '../../ui/EmptyState'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'

const SCRIPT = {
  ok: ['ok', 'server.scriptOk'], warning: ['warn', 'server.scriptWarning'], critical: ['crit', 'server.scriptCritical'], unknown: ['crit', 'server.scriptUnknown'],
} as const satisfies Record<string, readonly [Tone, StringKey]>

// Services and processes the agent watches (MONI_WATCH_SERVICES, MONI_WATCH_PROCESSES); the state always as text.
export function Services({ snapshot }: { snapshot: Snapshot | undefined }) {
  const services = snapshot?.host?.services ?? []
  const processes = snapshot?.host?.watched_processes ?? []
  const scripts = snapshot?.host?.script_checks ?? []
  if (services.length === 0 && processes.length === 0 && scripts.length === 0) return <EmptyState text={t('server.noServices')} />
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
      {scripts.length > 0 && (
        <Table id="scripts-h" title={t('server.scriptChecks')} header={[t('server.script'), t('server.state'), t('server.scriptMessage')]}>
          {scripts.map((c, i) => (
            <tr key={`${c.name}-${i}`} className="border-b border-border last:border-0">
              <RowHeader>{c.name ?? ''}</RowHeader>
              <Cell><StatusBadge tone={SCRIPT[c.status ?? 'unknown'][0]}>{t(SCRIPT[c.status ?? 'unknown'][1])}</StatusBadge></Cell>
              <Cell>{c.text || '–'}</Cell>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}
