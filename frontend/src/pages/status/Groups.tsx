import type { StatusEntry } from '../../api/types'
import { t } from '../../strings/en'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { Checkbox, Selection } from '../alerts/fields'

export interface GroupForm { name: string; mode: 'all' | 'any'; servers: Set<number>; checks: Set<number>; public: boolean }

const toggle = (set: Set<number>, id: number) => {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}

// Admins only, inside the status page form: name, how members combine, and the members from the page's own lists.
export function GroupsEditor({ groups, servers, checks, onChange }: {
  groups: GroupForm[]; servers: StatusEntry[]; checks: StatusEntry[]; onChange: (g: GroupForm[]) => void
}) {
  const set = (i: number, g: Partial<GroupForm>) => onChange(groups.map((x, j) => (j === i ? { ...x, ...g } : x)))
  return (
    <section aria-labelledby="status-groups-edit-h" className="flex flex-col gap-3">
      <h2 id="status-groups-edit-h" className="m-0 text-title font-semibold tracking-tight">{t('statusPage.groupsTitle')}</h2>
      <p className="m-0 text-sm text-muted">{t('statusPage.groupsIntro')}</p>
      {groups.map((g, i) => (
        // groups have no ID; the position keeps the fields mounted while the name changes
        <fieldset key={i} className="flex flex-col gap-3 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-medium">{g.name || t('statusPage.newGroup')}</legend>
          <Field label={t('statusPage.groupName')} value={g.name} maxLength={80} required onChange={(e) => set(i, { name: e.target.value })} />
          <Selection label={t('statusPage.groupMode')} value={g.mode} onChange={(e) => set(i, { mode: e.target.value as GroupForm['mode'] })}>
            <option value="all">{t('statusPage.modeAll')}</option>
            <option value="any">{t('statusPage.modeAny')}</option>
          </Selection>
          <div role="group" aria-label={t('statusPage.groupMembers', { name: g.name || t('statusPage.newGroup') })} className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-4">
            {servers.map((s) => s.id !== undefined && (
              <Checkbox key={`s${s.id}`} label={s.name} checked={g.servers.has(s.id)} onChange={() => set(i, { servers: toggle(g.servers, s.id!) })} />
            ))}
            {checks.map((c) => c.id !== undefined && (
              <Checkbox key={`c${c.id}`} label={c.name} checked={g.checks.has(c.id)} onChange={() => set(i, { checks: toggle(g.checks, c.id!) })} />
            ))}
          </div>
          <Checkbox label={t('statusPage.groupPublic')} checked={g.public} onChange={(v) => set(i, { public: v })} />
          <div>
            <Button onClick={() => onChange(groups.filter((_, j) => j !== i))}>{t('statusPage.removeGroup', { name: g.name || t('statusPage.newGroup') })}</Button>
          </div>
        </fieldset>
      ))}
      <div>
        <Button onClick={() => onChange([...groups, { name: '', mode: 'all', servers: new Set(), checks: new Set(), public: false }])}>
          {t('statusPage.addGroup')}
        </Button>
      </div>
    </section>
  )
}
