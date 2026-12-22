import { t, type StringKey } from '../../strings/en'

// The two fixed backend roles (admin, viewer); permissions as checked in the routes. Who has which role is in the user list.
const ROLES: { role: 'admin' | 'viewer'; name: StringKey; text: StringKey; may: StringKey[] }[] = [
  { role: 'admin', name: 'admin.roleAdmin', text: 'admin.roleAdminText',
    may: ['admin.canRead', 'admin.canServers', 'admin.canAlerts', 'admin.canUsers', 'admin.canTokens', 'admin.canAudit'] },
  { role: 'viewer', name: 'admin.roleViewer', text: 'admin.roleViewerText',
    may: ['admin.canRead', 'admin.canAccount'] },
]

export function Roles() {
  return (
    <section aria-labelledby="roles-h" className="flex flex-col gap-3">
      <h2 id="roles-h" className="m-0 text-title font-semibold tracking-tight">{t('admin.rolesTitle')}</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {ROLES.map((r) => (
          <section key={r.role} aria-labelledby={`role-${r.role}`} className="flex flex-col gap-3 card p-5">
            <h3 id={`role-${r.role}`} className="m-0 text-base font-medium">{t(r.name)}</h3>
            <p className="m-0 text-sm text-muted">{t(r.text)}</p>
            <h4 className="m-0 text-sm font-medium">{t('admin.roleCan')}</h4>
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
              {r.may.map((d) => <li key={d}>{t(d)}</li>)}
            </ul>
          </section>
        ))}
      </div>
    </section>
  )
}
