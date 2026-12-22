import type { ComponentState, StatusEntry, StatusPage } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { StatusBadge, type Tone } from '../../ui/StatusBadge'
import { Cell, RowHeader, Table } from '../../ui/Table'

const STATE: Record<ComponentState, [Tone, StringKey]> = {
  up: ['ok', 'statusPage.stateUp'], down: ['crit', 'statusPage.stateDown'],
  maintenance: ['neutral', 'statusPage.stateMaintenance'], unknown: ['neutral', 'statusPage.stateUnknown'],
}
const OVERALL: Record<StatusPage['overall'], [Tone, StringKey]> = {
  operational: ['ok', 'statusPage.overallOperational'], degraded: ['warn', 'statusPage.overallDegraded'],
  outage: ['crit', 'statusPage.overallOutage'], maintenance: ['neutral', 'statusPage.overallMaintenance'],
  unknown: ['neutral', 'statusPage.overallUnknown'],
}
const BORDER: Record<Tone, string> = { ok: 'border-l-ok', warn: 'border-l-warn', crit: 'border-l-crit', neutral: 'border-l-muted' }

export const percent = (v: number | null) => (v === null ? '–' : `${v.toFixed(2)} %`)
const date = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso))

// Color of one day: full or nearly full green, small gaps yellow, larger gaps red, no data grey.
export function dayTone(v: number | null): string {
  if (v === null) return 'bg-surface-2'
  if (v >= 99.5) return 'bg-ok'
  if (v >= 95) return 'bg-warn'
  return 'bg-crit'
}

export function Overall({ page }: { page: StatusPage }) {
  const [tone, key] = OVERALL[page.overall]
  return (
    <div role="status" className={`card border-l-4 px-4 py-3 text-lg font-semibold ${BORDER[tone]}`}>{t(key)}</div>
  )
}

// The days are decoration for sighted users (title on hover); the 30-day share next to them says the same as text.
function Days({ entry, days }: { entry: StatusEntry; days: string[] }) {
  return (
    <div aria-hidden="true" className="flex h-6 items-stretch gap-px">
      {entry.days.map((v, i) => (
        <span key={days[i] ?? i} title={t('statusPage.day', { date: date(days[i] ?? ''), value: v === null ? t('statusPage.noData') : percent(v) })}
          className={`w-1.5 rounded-sm ${dayTone(v)}`} />
      ))}
    </div>
  )
}

// Groups name their members (signed in) or only how they combine (public page).
function groupText(e: StatusEntry): string | null {
  if (!e.mode) return null
  const names = (e.members ?? []).map((m) => m.name).join(', ')
  if (e.members === undefined) return t(e.mode === 'any' ? 'statusPage.modeAnyShort' : 'statusPage.modeAllShort')
  return t(e.mode === 'any' ? 'statusPage.anyOf' : 'statusPage.allOf', { names: names || t('statusPage.noMembers') })
}

export function Entries({ id, title, entries, days, pick }: {
  id: string; title: string; entries: StatusEntry[]; days: string[]
  pick?: { selected: Set<number>; toggle: (id: number) => void }
}) {
  const header = [t('statusPage.colName'), t('statusPage.colState'), t('statusPage.colDays'), t('statusPage.colUptime')]
  if (pick) header.push(t('statusPage.colPublic'))
  return (
    <Table id={id} title={title} header={header}>
      {entries.map((e) => {
        const [tone, key] = STATE[e.state]
        return (
          <tr key={e.id ?? e.name} className="border-b border-border last:border-0">
            <RowHeader>
              {e.name}
              {groupText(e) && <span className="block text-meta font-normal wrap-anywhere text-muted">{groupText(e)}</span>}
            </RowHeader>
            <Cell><StatusBadge tone={tone}>{t(key)}</StatusBadge></Cell>
            <Cell><Days entry={e} days={days} /></Cell>
            <Cell num>{percent(e.uptime_percent)}</Cell>
            {pick && e.id !== undefined && (
              <Cell>
                <input type="checkbox" checked={pick.selected.has(e.id)} onChange={() => pick.toggle(e.id!)}
                  aria-label={t('statusPage.pick', { name: e.name })} className="size-5 accent-[var(--primary)]" />
              </Cell>
            )}
          </tr>
        )
      })}
    </Table>
  )
}
