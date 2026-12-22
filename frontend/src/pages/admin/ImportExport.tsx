import { useRef, useState, type ChangeEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../../api/client'
import { t, type StringKey } from '../../strings/en'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { Notice } from '../../ui/Notice'
import { Setting } from '../../ui/Setting'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Table, RowHeader, Cell } from '../../ui/Table'

type Action = 'create' | 'update' | 'unchanged' | 'skip' | 'error'
interface Plan {
  applied: boolean
  summary: Record<Action, number>
  entries: { section: string; name: string | null; action: Action; reason?: string }[]
}

const ACTION: Record<Action, [Tone, StringKey]> = {
  create: ['ok', 'config.create'], update: ['warn', 'config.update'], unchanged: ['neutral', 'config.unchanged'],
  skip: ['neutral', 'config.skip'], error: ['crit', 'config.error'],
}
const SECTION: Record<string, StringKey> = {
  servers: 'config.sectionServers', rules: 'config.sectionRules', checks: 'config.sectionChecks',
  maintenance_windows: 'config.sectionMaintenance', channels: 'config.sectionChannels', settings: 'config.sectionSettings',
}
const MAX_BYTES = 1024 * 1024

// Configuration as a file: download, then upload; the upload is always checked first and applied only on request.
export function ImportExport() {
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [doc, setDoc] = useState<unknown>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const run = useMutation({
    mutationFn: ({ file, apply }: { file: unknown; apply: boolean }) => api.post<Plan>(`/config/import${apply ? '?dry_run=false' : ''}`, file),
    onSuccess: (plan) => { if (plan.applied) void client.invalidateQueries() },
  })
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    run.reset()
    setDoc(null)
    setFileError(null)
    if (!file) return
    if (file.size > MAX_BYTES) { setFileError(t('config.tooLarge')); return }
    try {
      const parsed: unknown = JSON.parse(await file.text())
      setDoc(parsed)
      run.mutate({ file: parsed, apply: false }) // the parsed value itself: state from this render is not set yet
    } catch {
      setFileError(t('config.notJson'))
    }
  }
  const plan = run.data
  const changes = plan ? plan.entries.filter((x) => x.action !== 'unchanged') : []
  const error = run.error instanceof ApiError ? run.error.detail : run.error ? String(run.error) : null
  return (
    <>
      <Setting title={t('config.exportTitle')} text={t('config.exportText')}>
        {/* a plain GET with the session cookie: the browser downloads the file itself */}
        <a href="/api/v1/config/export" download
          className="inline-flex min-h-11 items-center gap-2 self-start rounded-xl border border-control bg-surface px-3 text-meta font-medium hover:bg-surface-2">
          <Icon name="arrowd" size={16} />{t('config.export')}
        </a>
      </Setting>
      <Setting title={t('config.importTitle')} text={t('config.importText')}>
        <Button className="self-start" onClick={() => input.current?.click()}>{t('config.choose')}</Button>
        <input ref={input} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1}
          aria-label={t('config.choose')} onChange={(e) => void choose(e)} />
        {fileError && <Notice kind="error">{fileError}</Notice>}
        {error && <Notice kind="error">{t('config.failed', { text: error })}</Notice>}
      </Setting>
      {plan && (
        <>
          <p role="status" className="m-0">
            {plan.applied ? t('config.applied') : plan.summary.error > 0 ? t('config.hasErrors', { n: plan.summary.error })
              : changes.length === 0 ? t('config.nothing') : t('config.planned', { create: plan.summary.create, update: plan.summary.update })}
          </p>
          {changes.length > 0 && (
            <Table id="config-plan-h" title={plan.applied ? t('config.appliedTitle') : t('config.planTitle')}
              header={[t('config.colSection'), t('config.colName'), t('config.colAction'), t('config.colReason')]}>
              {changes.map((x, i) => (
                <tr key={`${x.section}-${x.name}-${i}`} className="border-b border-border last:border-0">
                  <Cell>{SECTION[x.section] ? t(SECTION[x.section]!) : x.section}</Cell>
                  <RowHeader>{x.name ?? '–'}</RowHeader>
                  <Cell><StatusBadge tone={ACTION[x.action][0]}>{t(ACTION[x.action][1])}</StatusBadge></Cell>
                  <Cell>{x.reason ?? ''}</Cell>
                </tr>
              ))}
            </Table>
          )}
          {!plan.applied && plan.summary.error === 0 && plan.summary.create + plan.summary.update > 0 && (
            <div><Button kind="primary" disabled={run.isPending} onClick={() => run.mutate({ file: doc, apply: true })}>{t('config.apply')}</Button></div>
          )}
        </>
      )}
    </>
  )
}
