import { useUsers } from '../../api/queries'
import { t, type StringKey } from '../../strings/en'
import { Notice } from '../../ui/Notice'
import { Loading } from '../../ui/Loading'
import { errorText } from '../../ui/Messages'

// The two fixed backend roles (admin, viewer); permissions as checked in the routes.
const ROLES: { role: 'admin' | 'viewer'; name: StringKey; text: StringKey; may: StringKey[] }[] = [
  { role: 'admin', name: 'admin.roleAdmin', text: 'admin.roleAdminText',
    may: ['admin.canRead', 'admin.canServers', 'admin.canAlerts', 'admin.canUsers', 'admin.canTokens', 'admin.canAudit'] },
  { role: 'viewer', name: 'admin.roleViewer', text: 'admin.roleViewerText',
    may: ['admin.canRead', 'admin.canAccount'] },
]

export function Roles() {
  const list = useUsers()
  return (
    <div className="flex flex-col gap-4">
      {list.isError && <Notice kind="error">{errorText(list.error)}</Notice>}
      {list.isPending && <Loading text={t('admin.loading')} />}
      <div className="grid gap-4 md:grid-cols-2">
        {ROLES.map((r) => {
          const members = list.data?.filter((b) => b.role === r.role) ?? []
          return (
            <section key={r.role} aria-labelledby={`rolle-${r.role}`} className="flex flex-col gap-3 card p-5">
              <h2 id={`rolle-${r.role}`} className="m-0 text-base font-semibold">{t(r.name)}</h2>
              <p className="m-0 text-sm text-muted">{t(r.text)}</p>
              <h3 className="m-0 text-sm font-semibold">{t('admin.roleCan')}</h3>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
                {r.may.map((d) => <li key={d}>{t(d)}</li>)}
              </ul>
              {list.data && (
                <>
                  <h3 className="m-0 text-sm font-semibold">{t('admin.roleMembers', { count: members.length })}</h3>
                  {members.length === 0
                    ? <p className="m-0 text-sm text-muted">{t('admin.roleNobody')}</p>
                    : <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                        {members.map((b) => <li key={b.id}>{b.name || b.email}</li>)}
                      </ul>}
                </>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
