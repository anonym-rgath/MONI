import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { MonthlyReport } from '../../api/types'
import { t } from '../../strings/en'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { Explanation } from '../../ui/Explanation'
import { Icon } from '../../ui/Icon'
import { Loading } from '../../ui/Loading'
import { Notice } from '../../ui/Notice'
import { PageHeader } from '../../ui/PageHeader'
import { Cell, RowHeader, Table } from '../../ui/Table'
import { useTitle } from '../../ui/useTitle'

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

// The last 12 months, newest first, as YYYY-MM in local time.
export function months(now = new Date()): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
}
const monthName = (m: string) => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(`${m}-01T12:00:00`))
const percent = (v: number | null) => (v === null ? '–' : `${v.toFixed(2)} %`)
const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso))

// One CSV cell: quoted, and a leading = + - @ neutralized so spreadsheets do not run it.
const cell = (v: string | number) => {
  const s = String(v)
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}

function csv(r: MonthlyReport): string {
  const rows: (string | number)[][] = [['type', 'name', 'availability_or_success_percent', 'critical_alerts', 'warning_alerts']]
  for (const s of r.servers) rows.push(['server', s.name, s.availability_percent ?? '', s.alerts.critical, s.alerts.warning])
  for (const c of r.checks) rows.push(['check', c.name, c.success_percent ?? '', '', ''])
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
}

function download(r: MonthlyReport) {
  const url = URL.createObjectURL(new Blob([csv(r)], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `moni-report-${r.month}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export function Reports() {
  useTitle(t('reports.title'))
  const choices = months()
  // default: the last complete month
  const [month, setMonth] = useState(choices[1]!)
  const tz = zone()
  const report = useQuery({
    queryKey: ['reports', 'monthly', month, tz],
    queryFn: () => api.get<MonthlyReport>('/reports/monthly', { month, tz }),
    staleTime: 5 * 60_000,
  })
  const r = report.data
  return (
    <>
      <PageHeader title={t('reports.title')} intro={t('reports.intro')} actions={(
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">{t('reports.month')}</span>
            <select value={month} onChange={(e) => setMonth(e.target.value)} className="field min-h-11 md:min-h-10">
              {choices.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
          </label>
          <Button disabled={!r} onClick={() => r && download(r)}><Icon name="arrowd" size={16} />{t('reports.csv')}</Button>
          <Button disabled={!r} onClick={() => window.print()}>{t('reports.print')}</Button>
        </div>
      )} />
      <Explanation title={t('reports.explanationTitle')}>{t('reports.explanation', { zone: tz })}</Explanation>
      {report.isError && <Notice kind="error">{t('reports.error')}</Notice>}
      {report.isPending && <Loading text={t('reports.loading')} />}
      {r && (
        <>
          {/* on screen the month is in the header; its controls are not printed */}
          <p className="m-0 hidden text-title font-semibold print:block">{monthName(r.month)}</p>
          {r.availability_from > r.from && (
            <Notice>{t('reports.partial', { date: day(r.availability_from) })}</Notice>
          )}
          {r.servers.length === 0 ? <EmptyState text={t('reports.noServers')} /> : (
            <Table id="report-servers-h" title={t('reports.servers')}
              header={[t('reports.colServer'), t('reports.colAvailability'), t('reports.colCritical'), t('reports.colWarning')]}>
              {r.servers.map((s) => (
                <tr key={s.id} className="border-b border-border last:border-0">
                  <RowHeader>{s.name}</RowHeader>
                  <Cell num>{percent(s.availability_percent)}</Cell>
                  <Cell num>{s.alerts.critical}</Cell>
                  <Cell num>{s.alerts.warning}</Cell>
                </tr>
              ))}
            </Table>
          )}
          {r.checks.length > 0 && (
            <Table id="report-checks-h" title={t('reports.checks')}
              header={[t('reports.colCheck'), t('reports.colShownOn'), t('reports.colSuccess')]}>
              {r.checks.map((c) => (
                <tr key={c.id} className="border-b border-border last:border-0">
                  <RowHeader>{c.name}</RowHeader>
                  <Cell>{c.server ?? '–'}</Cell>
                  <Cell num>{percent(c.success_percent)}</Cell>
                </tr>
              ))}
            </Table>
          )}
        </>
      )}
    </>
  )
}
