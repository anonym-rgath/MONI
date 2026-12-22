import { useEffect, useState } from 'react'
import { useAudit } from '../../api/queries'
import type { AuditEntry } from '../../api/types'
import { t } from '../../strings/en'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { errorText } from '../../ui/Messages'
import { Loading } from '../../ui/Loading'
import { EmptyState } from '../../ui/EmptyState'
import { Icon } from '../../ui/Icon'
import type { Tone } from '../../ui/StatusBadge'
import { ColumnPicker, useColumns, type Column } from '../../ui/Columns'
import { Table, Cell } from '../../ui/Table'
import { CATEGORIES, actor, dayLabel, details, icon, isSelf, label, targetKind, timeOfDay, tone, type Category } from './auditEvents'

// Design system "DataTable": time and event always; who, affected and details by default (IP sits under "who").
const COLUMNS: Column[] = [
  { id: 'time', label: t('audit.colTime'), required: true },
  { id: 'event', label: t('audit.colEvent'), required: true },
  { id: 'who', label: t('audit.colWho') },
  { id: 'target', label: t('audit.colTarget') },
  { id: 'details', label: t('audit.colDetails') },
]
const DEFAULTS = ['time', 'event', 'who', 'target', 'details']
const BUBBLE: Record<Tone, string> = { crit: 'bg-crit-bg text-crit-text', warn: 'bg-warn-bg text-warn-text', ok: 'bg-ok-bg text-ok-text', neutral: 'bg-surface-2 text-text-2' }
const SEARCH_DELAY = 300 // ms after the last keystroke

// Entries in day groups, keeping the server's order (newest first).
function byDay(entries: AuditEntry[], now: number) {
  const days: { day: string; entries: AuditEntry[] }[] = []
  for (const e of entries) {
    const day = dayLabel(Date.parse(e.ts), now)
    if (days.at(-1)?.day !== day) days.push({ day, entries: [] })
    days.at(-1)!.entries.push(e)
  }
  return days
}

function exportUrl(category: Category | null, q: string) {
  const params = new URLSearchParams()
  if (category) params.set('category', category)
  if (q) params.set('q', q)
  const query = params.toString()
  return `/api/v1/audit/export${query ? `?${query}` : ''}`
}

// All fields are server data and appear only as text (D5): JSX escapes, details as label/value text.
export function Audit() {
  const [now] = useState(() => Date.now()) // reference for "Today"/"Yesterday"; a reload moves it
  const [cat, setCat] = useState<Category | null>(null)
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setQ(input.trim()), SEARCH_DELAY)
    return () => clearTimeout(id)
  }, [input])
  const audit = useAudit({ category: cat ?? undefined, q })
  const columns = useColumns('audit', COLUMNS, DEFAULTS)
  const entries = audit.data?.pages.flatMap((p) => p.entries) ?? []
  const filtered = cat !== null || q !== ''
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative lg:w-80">
          <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input type="search" aria-label={t('audit.search')} placeholder={t('audit.searchHint')} value={input} onChange={(e) => setInput(e.target.value)}
            maxLength={100} className="min-h-11 w-full rounded-xl border border-control bg-surface pr-3 pl-9 md:min-h-9.5" />
        </div>
        <div role="group" aria-label={t('audit.filter')} className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button key={c.label} type="button" aria-pressed={cat === c.id} onClick={() => setCat(c.id)}
              className={`min-h-11 cursor-pointer rounded-full px-3.5 text-meta font-medium md:min-h-8.5 ${cat === c.id ? 'bg-text text-surface' : 'border border-control bg-surface text-text-2 hover:bg-surface-2'}`}>
              {t(c.label)}
            </button>
          ))}
        </div>
      </div>
      {audit.isError && <Notice kind="error">{errorText(audit.error)}</Notice>}
      {audit.isPending && <Loading text={t('admin.loading')} />}
      {audit.data && entries.length === 0 && <EmptyState text={filtered ? t('audit.noMatch') : t('admin.auditEmpty')} />}
      {entries.length > 0 && (
        <Table single id="audit-h" title={t('admin.auditList')} grouped header={COLUMNS.filter((c) => columns.has(c.id)).map((c) => c.label)}
          action={(
            <div className="flex flex-wrap items-center gap-2">
              <ColumnPicker all={COLUMNS} columns={columns} />
              {/* a plain GET with the session cookie: the browser downloads the file itself */}
              <a href={exportUrl(cat, q)} download title={t('audit.exportHint')}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-control bg-surface px-3 text-meta font-medium hover:bg-surface-2 sm:min-h-9">
                <Icon name="arrowd" size={16} />{t('audit.export')}
              </a>
            </div>
          )}>
          {byDay(entries, now).map((g) => (
            <tbody key={g.day}>
              <tr>
                <th scope="rowgroup" colSpan={columns.shown.length} className="eyebrow px-3 pt-5 pb-2 text-left text-muted">{g.day}</th>
              </tr>
              {g.entries.map((e) => {
                const shade = tone(e)
                const kind = targetKind(e.action)
                const pairs = details(e.details)
                return (
                  <tr key={e.id} className="border-t border-border align-top">
                    <Cell num><span className="text-text-2">{timeOfDay(Date.parse(e.ts))}</span></Cell>
                    <Cell>
                      <div className="flex min-w-56 items-start gap-3">
                        <span aria-hidden="true" className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg ${BUBBLE[shade]}`}><Icon name={icon(e.action)} size={16} /></span>
                        <div className="flex flex-col">
                          <span className={`font-medium ${shade === 'crit' ? 'text-crit-text' : ''}`}>{label(e.action)}</span>
                          <code className="num text-xs text-muted">{e.action}</code>
                        </div>
                      </div>
                    </Cell>
                    {columns.has('who') && (
                      <Cell>
                        <div className="flex min-w-48 flex-col">
                          <span className="break-words">{actor(e.actor)}</span>
                          {e.ip && <span className="num text-xs text-muted">{e.ip}</span>}
                        </div>
                      </Cell>
                    )}
                    {columns.has('target') && (
                      <Cell>
                        <div className="flex min-w-48 flex-col">
                          {isSelf(e) ? <span className="text-text-2">{t('audit.own')}</span>
                            : <span className="[overflow-wrap:anywhere]">{e.target ?? t('admin.none')}</span>}
                          {kind && e.target && !isSelf(e) && <span className="text-xs text-muted">{kind}</span>}
                        </div>
                      </Cell>
                    )}
                    {columns.has('details') && (
                      <Cell>
                        {pairs.length === 0 ? <span className="text-muted">{t('admin.none')}</span> : (
                          <ul className="m-0 flex min-w-48 list-none flex-wrap gap-1.5 p-0">
                            {pairs.map((p) => (
                              <li key={p.key} className="max-w-full rounded-md bg-surface-2 px-2 py-0.5 text-xs [overflow-wrap:anywhere]">
                                <span className="text-muted">{p.label}</span> <span className="num">{p.text}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Cell>
                    )}
                  </tr>
                )
              })}
            </tbody>
          ))}
        </Table>
      )}
      {audit.hasNextPage && (
        <div>
          <Button disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
            {audit.isFetchingNextPage ? t('admin.loading') : t('admin.loadOlder')}
          </Button>
        </div>
      )}
    </div>
  )
}
